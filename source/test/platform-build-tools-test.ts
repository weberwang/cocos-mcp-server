import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProjectBuildTools } from '../tools/project-build-tools';
import { ProjectTools } from '../tools/project-tools';
import { MCPServer } from '../mcp-server';

/** 用构建队列替身验证平台参数、任务身份、产物状态和工具开关。 */
async function run(): Promise<void> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-platform-test-'));
    const scene = '080ca935-c323-485a-b1c3-19736ca0a9cd';
    const tasks = new Map<string, any>();
    const messages: string[] = [];
    const platforms = ['web-mobile', 'web-desktop', 'wechatgame', 'bytedance-mini-game', 'windows', 'ios', 'mac'];
    const registered = new Set(platforms);
    const previousEditor = (globalThis as any).Editor;
    const deps = {
        projectPath: () => root,
        hostPlatform: 'win32' as NodeJS.Platform,
        request: async (_pkg: string, message: string, ...args: any[]): Promise<any> => {
            messages.push(message);
            if (message === 'query-platform-config') {
                return { order: [...registered], native: ['windows', 'ios', 'mac'], config: Object.fromEntries([...registered].map(name => [name, {}])) };
            }
            if (message === 'query-worker-ready' || message === 'query-ready') return true;
            if (message === 'query-tasks-info') return { free: true, list: [...tasks.values()] };
            if (message === 'query-asset-info') {
                return args[0] === scene ? { uuid: scene, url: 'db://assets/scenes/Startup.scene', imported: true, invalid: false, type: 'cc.SceneAsset' } : null;
            }
            if (message === 'query-task') return tasks.get(args[0]) || null;
            if (message === 'check-and-complete-options') {
                const options = args[0];
                return {
                    ...options,
                    scenes: [],
                    packages: { ...options.packages, [options.platform]: { ...options.packages[options.platform] } },
                    nextStages: ['make', 'run'],
                    buildStageGroup: { make: true, run: true },
                };
            }
            if (message === 'add-task') {
                const options = args[0];
                tasks.set(options.taskId, { id: options.taskId, type: 'build', state: 'waiting', stage: 'build', progress: 0, message: '', options });
                return 1;
            }
            throw new Error(`未预期的编辑器消息：${message}`);
        },
    };
    const tool = new ProjectBuildTools(deps);
    const common = { requestId: 'shared', startScene: scene };

    /** 验证失败请求没有被提交，防止参数错误影响构建队列。 */
    const rejects = async (args: any): Promise<void> => {
        const count = messages.filter(message => message === 'add-task').length;
        const result = await tool.execute('export_platform_project', args);
        assert.equal(result.success, false, JSON.stringify(result));
        assert.equal(messages.filter(message => message === 'add-task').length, count);
    };

    /** 完成替身任务并逐个创建产物标志，检查产物判定和状态约束。 */
    const verifyArtifacts = async (platform: string, data: any, markers: string[]): Promise<void> => {
        const task = tasks.get(data.taskId);
        assert.ok(task);
        assert.deepEqual(task.options.nextStages, []);
        assert.deepEqual(task.options.buildStageGroup, {});
        assert.ok(task.options.scenes.some((item: any) => item.uuid === scene));
        task.state = 'success';
        const statusArgs = { platform, requestId: common.requestId };
        const missing = await tool.execute('get_platform_build_status', statusArgs);
        assert.equal(missing.success, true, JSON.stringify(missing));
        assert.equal(missing.data.artifactVerified, false);
        fs.mkdirSync(data.projectPath, { recursive: true });
        for (const marker of markers) fs.writeFileSync(path.join(data.projectPath, marker), '');
        const done = await tool.execute('get_platform_build_status', statusArgs);
        assert.equal(done.success, true, JSON.stringify(done));
        assert.equal(done.data.artifactVerified, true);
        task.state = 'failure';
        const failed = await tool.execute('get_platform_build_status', statusArgs);
        assert.equal(failed.data.artifactVerified, false);
    };

    try {
        const names = tool.getTools().map(item => item.name);
        for (const name of ['export_platform_project', 'get_platform_build_status', 'get_platform_build_log']) {
            assert.ok(names.includes(name));
            assert.ok(new ProjectTools().getTools().some(item => item.name === name));
        }

        await rejects({ ...common, platform: 'unknown' });
        await rejects({ ...common, platform: 'android', packageName: 'com.example.game' });
        await rejects({ ...common, platform: 'web-mobile', appId: 'not-applicable' });
        await rejects({ ...common, platform: 'wechatgame' });
        await rejects({ ...common, platform: 'bytedance-mini-game' });
        await rejects({ ...common, platform: 'ios', packageName: 'com.example.game' });
        await rejects({ ...common, platform: 'mac', packageName: 'com.example.game' });
        registered.delete('web-desktop');
        await rejects({ ...common, platform: 'web-desktop' });
        registered.add('web-desktop');

        const webInput = { ...common, platform: 'web-mobile' };
        const web = await tool.execute('export_platform_project', webInput);
        assert.equal(web.success, true, JSON.stringify(web));
        assert.equal(web.data.outputPath, path.join(root, 'build', 'web-mobile-mcp-shared'));
        assert.equal(web.data.projectPath, web.data.outputPath);
        const repeat = await tool.execute('export_platform_project', webInput);
        assert.equal(repeat.success, true, JSON.stringify(repeat));
        assert.equal(repeat.data.reused, true);
        assert.equal(repeat.data.taskId, web.data.taskId);
        await rejects({ ...webInput, debug: true });
        await verifyArtifacts('web-mobile', web.data, ['index.html']);

        const wxInput = { ...common, platform: 'wechatgame', appId: 'wx1234567890abcdef' };
        const wx = await tool.execute('export_platform_project', wxInput);
        assert.equal(wx.success, true, JSON.stringify(wx));
        assert.notEqual(wx.data.taskId, web.data.taskId);
        assert.equal(tasks.get(wx.data.taskId).options.packages.wechatgame.appid, wxInput.appId);
        assert.equal(wx.data.projectPath, wx.data.outputPath);
        await rejects({ ...wxInput, appId: 'wx9999999999999999' });
        await verifyArtifacts('wechatgame', wx.data, ['game.js', 'game.json', 'project.config.json']);

        const windows = await tool.execute('export_platform_project', { ...common, platform: 'windows' });
        assert.equal(windows.success, true, JSON.stringify(windows));
        assert.notEqual(windows.data.taskId, web.data.taskId);
        assert.equal(windows.data.projectPath, path.join(windows.data.outputPath, 'proj'));
        await verifyArtifacts('windows', windows.data, ['cfg.cmake']);

        const desktop = await tool.execute('export_platform_project', { ...common, platform: 'web-desktop' });
        assert.equal(desktop.success, true, JSON.stringify(desktop));
        await verifyArtifacts('web-desktop', desktop.data, ['index.html']);

        const douyin = await tool.execute('export_platform_project', { ...common, platform: 'bytedance-mini-game', appId: 'tt12345678' });
        assert.equal(douyin.success, true, JSON.stringify(douyin));
        assert.equal(tasks.get(douyin.data.taskId).options.packages['bytedance-mini-game'].appid, 'tt12345678');
        await verifyArtifacts('bytedance-mini-game', douyin.data, ['game.js', 'game.json', 'project.config.json']);

        const appleTool = new ProjectBuildTools({ ...deps, hostPlatform: 'darwin' });
        for (const platform of ['ios', 'mac']) {
            const invalid = await appleTool.execute('export_platform_project', { ...common, platform, packageName: 'com.example.123' });
            assert.match(invalid.error || '', /包名格式无效/);
            const apple = await appleTool.execute('export_platform_project', { ...common, platform, packageName: 'com.example.game' });
            assert.equal(apple.success, true, JSON.stringify(apple));
            assert.equal(tasks.get(apple.data.taskId).options.packages[platform].packageName, 'com.example.game');
            assert.equal(apple.data.projectPath, path.join(apple.data.outputPath, 'proj'));
            await verifyArtifacts(platform, apple.data, ['cfg.cmake']);
        }

        const log = await tool.execute('get_platform_build_log', { platform: 'web-mobile', requestId: common.requestId });
        assert.equal(log.success, true, JSON.stringify(log));
        assert.equal(log.data.available, false);
        fs.writeFileSync(web.data.logPath, 'first\nsecond\nlast');
        const tail = await tool.execute('get_platform_build_log', { platform: 'web-mobile', requestId: common.requestId, tailLines: 2 });
        assert.equal(tail.success, true, JSON.stringify(tail));
        assert.equal(tail.data.text, 'second\nlast');

        // 直接构造 MCP 请求也应受到工具配置约束。
        const editorMessages: string[] = [];
        (globalThis as any).Editor = {
            Project: { path: root },
            Message: {
                /** 记录 MCP 分发到 Creator 替身的实际调用。 */
                request: async (pkg: string, message: string, ...args: any[]) => {
                    editorMessages.push(message);
                    return deps.request(pkg, message, ...args);
                },
            },
        };
        const server = new MCPServer({ port: 0, autoStart: false, enableDebugLog: false, maxConnections: 10, allowedOrigins: [] });
        server.updateEnabledTools([]);
        for (const name of ['project_export_platform_project', 'project_get_platform_build_status', 'project_get_platform_build_log']) {
            assert.ok(!server.getAvailableTools().some(item => item.name === name));
            const result = await server.executeToolCall(name, webInput);
            assert.equal(result.success, false);
            assert.match(result.error, /未启用/);
        }
        assert.deepEqual(editorMessages, []);
        server.updateEnabledTools([{ category: 'project', name: 'get_platform_build_status' }]);
        const routed = await server.executeToolCall('project_get_platform_build_status', { platform: 'web-mobile', requestId: common.requestId });
        assert.equal(routed.success, true, JSON.stringify(routed));
        assert.equal(routed.data.taskId, web.data.taskId);
        assert.deepEqual(editorMessages, ['query-task']);
        console.log('多平台构建工具定向测试通过');
    } finally {
        (globalThis as any).Editor = previousEditor;
        fs.rmSync(root, { recursive: true, force: true });
    }
}

void run().catch(error => { console.error(error); process.exitCode = 1; });
