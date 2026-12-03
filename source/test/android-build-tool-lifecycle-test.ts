import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { MCPServer } from '../mcp-server';

/** 使用真实 MCP 分发和替身依赖执行 main 导出方法，不监听端口也不写用户配置。 */
async function run(): Promise<void> {
    const buildTool = { category: 'project', name: 'export_android_project', enabled: true, description: '' };
    const fakeSettings = { port: 9527, autoStart: false, enableDebugLog: false, allowedOrigins: [], maxConnections: 10 };
    const editorMessages: string[] = [];
    const globalEditor = (globalThis as any).Editor;
    (globalThis as any).Editor = { Project: { path: 'E:/fake-project' }, Message: { request: async (_pkg: string, message: string) => { editorMessages.push(message); return null; } } };
    let currentServer: FakeServer;
    let currentManager!: FakeManager;
    const snapshots: boolean[] = [];
    /** 使用真实工具列表与分发，替换监听和关闭以避免启动任何进程或服务。 */
    class FakeServer extends MCPServer {
        constructor(settings: typeof fakeSettings) { super(settings); currentServer = this; }
        async start(): Promise<void> { snapshots.push(this.getAvailableTools().some(tool => tool.name === 'project_export_android_project')); }
        stop(): void { /* 测试替身不创建服务。 */ }
    }
    /** 模拟配置创建、切换、更新和删除的实际选择语义。 */
    class FakeManager {
        configs = new Map<string, boolean>([['disabled', false], ['enabled', true]]);
        current = 'disabled';
        constructor() { currentManager = this; }
        getEnabledTools(): any[] { return this.configs.get(this.current) ? [buildTool] : []; }
        getCurrentConfiguration(): any { return { id: this.current }; }
        createConfiguration(name: string): any { this.configs.set(name, true); this.current = name; return { id: name }; }
        updateConfiguration(id: string, update: any): any { this.configs.set(id, update.enabled); return { id }; }
        deleteConfiguration(id: string): void { this.configs.delete(id); if (this.current === id) this.current = this.configs.keys().next().value || ''; }
        setCurrentConfiguration(id: string): void { if (!this.configs.has(id)) throw new Error('missing'); this.current = id; }
        updateToolStatus(_id: string, _category: string, _name: string, enabled: boolean): void { this.configs.set(this.current, enabled); }
        updateToolStatusBatch(_id: string, updates: any[]): void { this.configs.set(this.current, updates[0].enabled); }
    }
    const modules = { MCPServer: FakeServer, ToolManager: FakeManager, configureAIClients: () => ({ success: true }) };
    const stubRequire = (name: string): any => {
        if (name === './runtime-modules') return { loadRuntimeModules: () => modules };
        if (name === './settings') return { readSettings: () => fakeSettings, saveSettings: () => {} };
        if (name === './reload-helper') return { CURRENT_EXTENSION_NAME: 'cocos-mcp-server', ensureReloadHelperExtension: () => {} };
        return require(name);
    };
    const filename = path.join(__dirname, '..', 'main.js');
    const mainModule = { exports: {} as any };
    const context = vm.createContext({ console, setTimeout, Editor: { Package: { getPath: () => '', register: () => {}, enable: () => {} } } });
    const loadModule = vm.runInContext(`(function(require,module,exports,__dirname,__filename){${fs.readFileSync(filename, 'utf8')}\n})`, context);
    loadModule(stubRequire, mainModule, mainModule.exports, path.dirname(filename), filename);
    const main = mainModule.exports;
    /** 判断当前真实分发结果是否允许进入 Android 构建工具。 */
    const isAllowed = async (): Promise<boolean> => {
        const result = await currentServer.executeToolCall('project_export_android_project', { requestId: '../invalid' });
        assert.equal(result.success, false);
        return !String(result.error).includes('未启用');
    };
    try {
        main.load();
        assert.equal(await isAllowed(), false);
        assert.equal(snapshots[0], false);
        await main.methods.updateSettings({ ...fakeSettings, port: 9528 });
        assert.equal(snapshots[1], false, '重建服务必须在启动前同步禁用配置');
        assert.equal(await isAllowed(), false);
        await main.methods.setCurrentToolConfiguration('enabled');
        assert.equal(await isAllowed(), true);
        await main.methods.setCurrentToolConfiguration('disabled');
        assert.equal(await isAllowed(), false);
        await main.methods.createToolConfiguration('created');
        assert.equal(await isAllowed(), true);
        await main.methods.updateToolConfiguration('created', { enabled: false });
        assert.equal(await isAllowed(), false);
        await main.methods.updateToolStatus('project', 'export_android_project', true);
        assert.equal(await isAllowed(), true);
        await main.methods.updateToolStatusBatch([{ category: 'project', name: 'export_android_project', enabled: false }]);
        assert.equal(await isAllowed(), false);
        await main.methods.updateToolConfiguration('created', { enabled: true });
        assert.equal(await isAllowed(), true);
        await main.methods.deleteToolConfiguration('created');
        assert.equal(currentManager.current, 'disabled');
        assert.equal(await isAllowed(), false);
        await main.methods.startServer();
        assert.equal(snapshots[snapshots.length - 1], false);
        assert.equal(main.methods.getFilteredToolsList().some((tool: any) => tool.name === 'project_export_android_project'), false);
        assert.deepEqual(editorMessages, [], '禁用或参数校验阶段不得发送构建消息');
        console.log('Android 构建工具生命周期测试通过');
    } finally {
        main.unload();
        (globalThis as any).Editor = globalEditor;
    }
}

void run().catch(error => { console.error(error); process.exitCode = 1; });
