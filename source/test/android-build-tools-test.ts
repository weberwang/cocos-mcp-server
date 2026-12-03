import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProjectBuildTools, ProjectBuildDeps } from '../tools/project-build-tools';
import { ProjectTools } from '../tools/project-tools';
import { ToolManager } from '../tools/tool-manager';
import { MCPServer } from '../mcp-server';
import { activateGroup, deactivateGroup } from '../tools/tool-groups';

/** 构造真实临时目录与可控构建队列，覆盖文件和消息边界。 */
async function run(): Promise<void> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-android-test-'));
    const scene = '080ca935-c323-485a-b1c3-19736ca0a9cd';
    const requests: any[] = [];
    const tasks = new Map<string, any>();
    let ready = true;
    let assetReady = true;
    let complete = true;
    let accepted = 1;
    let wait: Promise<void> | undefined;
    let extraTask: any = null;
    const deps: ProjectBuildDeps = {
        projectPath: () => root,
        request: async (pkg, message, ...args) => {
            requests.push([pkg, message, ...args]);
            if (message === 'query-worker-ready') return ready;
            if (message === 'query-ready') return assetReady;
            if (message === 'query-tasks-info') return { free: true, list: [...tasks.values(), ...(extraTask ? [extraTask] : [])] };
            if (message === 'query-asset-info') return args[0] === scene ? { uuid: scene, url: 'db://assets/scenes/Startup.scene', imported: true, invalid: false, type: 'cc.SceneAsset' } : null;
            if (message === 'query-task') { if (wait) await wait; return tasks.get(args[0]) || null; }
            if (message === 'check-and-complete-options') return complete ? { ...args[0], scenes: [], packages: { android: { ...args[0].packages.android }, native: { xxteaKey: 'hidden-key' } } } : undefined;
            if (message === 'add-task') {
                if (accepted === 1) tasks.set(args[0].taskId, { id: args[0].taskId, type: 'build', state: 'waiting', stage: 'build', progress: 0, message: '', options: args[0] });
                return accepted;
            }
            throw new Error('unexpected');
        },
    };
    const tool = new ProjectBuildTools(deps);
    const input = { requestId: 'run1', packageName: 'com.example.game', startScene: scene };
    /** 断言请求失败且不包含隐藏配置。 */
    const rejects = async (name: string, args: any, pattern: RegExp): Promise<void> => {
        const result = await tool.execute(name, args);
        assert.equal(result.success, false);
        assert.match(result.error || '', pattern);
        assert.doesNotMatch(JSON.stringify(result), /hidden-key/);
    };
    try {
        assert.deepEqual(tool.getTools().map(t => t.name).filter(name => name.includes('_android_')), ['export_android_project', 'get_android_build_status', 'get_android_build_log']);
        assert.ok(new ProjectTools().getTools().some(t => t.name === 'export_android_project'));
        await rejects('export_android_project', { ...input, outputName: '../outside' }, /格式/);
        await rejects('export_android_project', { ...input, packageName: 'com' }, /包名/);
        await rejects('export_android_project', { ...input, startScene: '280ca935-c323-485a-b1c3-19736ca0a9cd' }, /启动场景/);
        await rejects('export_android_project', { ...input, stage: 'run' }, /不支持/);
        await rejects('get_android_build_status', { requestId: 'missing' }, /未找到/);
        ready = false;
        await rejects('export_android_project', input, /未就绪/);
        ready = true;
        assetReady = false;
        await rejects('export_android_project', input, /未就绪/);
        assetReady = true;
        extraTask = { state: 'processing' };
        await rejects('export_android_project', input, /构建任务/);
        extraTask = null;
        fs.mkdirSync(path.join(root, 'build', 'android-mcp-run1'), { recursive: true });
        await rejects('export_android_project', input, /已存在/);
        fs.rmdirSync(path.join(root, 'build', 'android-mcp-run1'));
        complete = false;
        await rejects('export_android_project', input, /校验/);
        complete = true;
        accepted = 0;
        await rejects('export_android_project', input, /未接受/);
        accepted = 1;
        let release = () => {};
        wait = new Promise<void>(resolve => { release = resolve; });
        const first = tool.execute('export_android_project', input);
        await rejects('export_android_project', { ...input, requestId: 'run2' }, /正在提交/);
        wait = undefined;
        release();
        const created = await first;
        assert.equal(created.success, true);
        assert.equal(created.data.state, 'waiting');
        assert.equal(created.data.artifactVerified, false);
        assert.doesNotMatch(JSON.stringify(created), /hidden-key/);
        const task = tasks.get(created.data.taskId);
        assert.deepEqual(task.options.nextStages, []);
        assert.deepEqual(task.options.buildStageGroup, {});
        assert.equal(task.options.sourceMaps, false);
        assert.equal(task.options.packAutoAtlas, false);
        assert.ok(task.options.scenes.some((item: any) => item.uuid === scene));
        const repeated = await tool.execute('export_android_project', input);
        assert.equal(repeated.data.reused, true);
        await rejects('export_android_project', { ...input, packageName: 'com.example.other' }, /不同/);
        task.state = 'success';
        task.progress = 1;
        let status = await tool.execute('get_android_build_status', { requestId: input.requestId });
        assert.equal(status.data.artifactVerified, false);
        fs.mkdirSync(created.data.projectPath, { recursive: true });
        fs.writeFileSync(path.join(created.data.projectPath, 'build.gradle'), '');
        fs.mkdirSync(path.join(created.data.projectPath, 'settings.gradle'));
        status = await tool.execute('get_android_build_status', { requestId: input.requestId });
        assert.equal(status.data.artifactVerified, false);
        fs.rmdirSync(path.join(created.data.projectPath, 'settings.gradle'));
        fs.writeFileSync(path.join(created.data.projectPath, 'settings.gradle'), '');
        status = await tool.execute('get_android_build_status', { requestId: input.requestId });
        assert.equal(status.data.artifactVerified, true);
        task.state = 'failure';
        status = await tool.execute('get_android_build_status', { requestId: input.requestId });
        assert.equal(status.data.state, 'failure');
        assert.equal(status.data.artifactVerified, false);
        let log = await tool.execute('get_android_build_log', { requestId: input.requestId });
        assert.equal(log.data.available, false);
        task.options.packages.android.keystorePassword = 'pass"word\\tail';
        task.options.packages.android.devKey = 'very-secret';
        task.message = `无法使用 ${JSON.stringify(task.options.packages.android.keystorePassword)} 与 hidden-key`;
        status = await tool.execute('get_android_build_status', { requestId: input.requestId });
        assert.doesNotMatch(JSON.stringify(status), /pass|word|tail|very-secret|hidden-key/);
        fs.writeFileSync(created.data.logPath, `first\npassword=very-secret\nvalues ${JSON.stringify(task.options.packages.android.keystorePassword)} hidden-key very-secret\nlast`);
        log = await tool.execute('get_android_build_log', { requestId: input.requestId, tailLines: 3 });
        assert.doesNotMatch(JSON.stringify(log), /pass|word|tail|very-secret|hidden-key|first/);
        await rejects('get_android_build_log', { requestId: input.requestId, path: 'elsewhere' }, /参数/);
        await rejects('get_android_build_log', { requestId: input.requestId, tailLines: 201 }, /日志行数/);
        task.options.taskName = 'another-tool';
        await rejects('get_android_build_status', { requestId: input.requestId }, /未找到/);
        task.options.taskName = 'mcp-android-run1';
        const maxIdResult = await tool.execute('export_android_project', { ...input, requestId: 'a'.repeat(64) });
        assert.equal(maxIdResult.success, true);
        assert.equal(maxIdResult.data.outputPath.endsWith(`android-mcp-${'a'.repeat(64)}`), true);
        tasks.get(maxIdResult.data.taskId).state = 'failure';
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-android-out-'));
        try {
            fs.symlinkSync(outside, path.join(root, 'build', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
            await rejects('export_android_project', { ...input, requestId: 'linked', outputName: 'linked' }, /符号链接/);
            fs.unlinkSync(path.join(root, 'build', 'linked'));
        } finally { fs.rmSync(outside, { recursive: true, force: true }); }
        assert.equal(requests.filter(item => item[1] === 'add-task').length, 3);
        // 旧配置新增工具时继承构建工具开关，已有显式选择不得被覆盖。
        const settingsDirectory = path.join(root, 'settings');
        fs.mkdirSync(settingsDirectory);
        const config = { configurations: [{ id: 'test', name: 'test', tools: [
            { category: 'project', name: 'build_project', enabled: true, description: '' },
            { category: 'project', name: 'get_android_build_log', enabled: false, description: '' },
        ] }], currentConfigId: 'test', maxConfigSlots: 5 };
        fs.writeFileSync(path.join(settingsDirectory, 'tool-manager.json'), JSON.stringify(config));
        (globalThis as any).Editor = { Project: { path: root } };
        const manager = new ToolManager();
        const enabled = manager.getEnabledTools().filter(item => item.category === 'project').map(item => item.name);
        assert.ok(enabled.includes('export_android_project'));
        assert.ok(enabled.includes('get_android_build_status'));
        assert.ok(!enabled.includes('get_android_build_log'));
        const routed = await new ProjectTools().execute('get_android_build_status', { requestId: '../bad' });
        assert.equal(routed.success, false);
        // 直接走 MCPServer 分发，验证列表开关不能通过手工请求绕过。
        const editorRequests: string[] = [];
        (globalThis as any).Editor.Message = { request: async (_pkg: string, message: string) => { editorRequests.push(message); return message === 'query-worker-ready' ? false : null; } };
        const server = new MCPServer({ port: 0, autoStart: false, enableDebugLog: false, maxConnections: 10, allowedOrigins: [] });
        server.updateEnabledTools([{ category: 'project', name: 'get_android_build_status' }]);
        const disabled = await server.executeToolCall('project_export_android_project', input);
        assert.equal(disabled.success, false);
        assert.deepEqual(editorRequests, []);
        server.updateEnabledTools([]);
        for (const name of ['project_export_android_project', 'project_get_android_build_status', 'project_get_android_build_log']) {
            assert.equal((await server.executeToolCall(name, input)).success, false);
        }
        assert.ok(!server.getAvailableTools().some(item => item.name === 'project_export_android_project'));
        assert.deepEqual(editorRequests, []);
        server.updateEnabledTools([{ category: 'project', name: 'export_android_project' }]);
        const enabledResult = await server.executeToolCall('project_export_android_project', input);
        assert.equal(enabledResult.success, false);
        assert.match(enabledResult.error, /未就绪/);
        assert.deepEqual(editorRequests, ['query-task', 'query-worker-ready']);
        deactivateGroup('asset');
        const beforeGroupCheck = editorRequests.length;
        assert.equal((await server.executeToolCall('project_export_android_project', input)).success, false);
        assert.equal(editorRequests.length, beforeGroupCheck);
        activateGroup('asset');
        console.log('Android 构建工具定向测试通过');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

void run().catch(error => { console.error(error); process.exitCode = 1; });
