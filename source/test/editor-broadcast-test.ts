import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import * as vm from 'node:vm';
import { BroadcastTools, SUPPORTED_BROADCASTS } from '../tools/broadcast-tools';

/** 模拟扩展运行时并连接真实广播日志，避免启动 Creator 或 HTTP 服务。 */
function createMainHarness(): { main: any; servers: Array<{ broadcasts: BroadcastTools }> } {
    const servers: Array<{ broadcasts: BroadcastTools }> = [];
    /** 每次重建服务时创建独立日志，模拟当前服务实例的生命周期。 */
    class FakeServer {
        readonly broadcasts = new BroadcastTools();
        running = false;
        constructor(_settings: unknown) { servers.push(this); }
        async start(): Promise<void> { this.running = true; }
        stop(): void { this.running = false; }
        getStatus(): { running: boolean } { return { running: this.running }; }
        getAvailableTools(): unknown[] { return []; }
        updateEnabledTools(_tools: unknown[]): void { /* 测试无需启停配置。 */ }
        receiveEditorBroadcast(message: string, ...args: unknown[]): void {
            this.broadcasts.receiveEditorBroadcast(message, ...args);
        }
    }
    /** 提供入口装配需要的最小工具配置。 */
    class FakeToolManager {
        getEnabledTools(): unknown[] { return []; }
    }
    const runtime = { MCPServer: FakeServer, ToolManager: FakeToolManager };
    const settings = { port: 9527, autoStart: false, enableDebugLog: false, allowedOrigins: [], maxConnections: 10 };
    const stubRequire = (name: string): unknown => {
        if (name === './runtime-modules') return { loadRuntimeModules: () => runtime };
        if (name === './settings') return { readSettings: () => settings, saveSettings: () => {} };
        if (name === './reload-helper') return { CURRENT_EXTENSION_NAME: 'cocos-mcp-server', ensureReloadHelperExtension: () => {} };
        return require(name);
    };
    const filename = path.join(__dirname, '..', 'main.js');
    const target = { exports: {} as any };
    const context = vm.createContext({
        console,
        setTimeout,
        Editor: { Package: { getPath: () => '', register: () => {}, enable: () => {} } },
    });
    const load = vm.runInContext(`(function(require,module,exports,__dirname,__filename){${fs.readFileSync(filename, 'utf8')}\n})`, context);
    load(stubRequire, target, target.exports, path.dirname(filename), filename);
    return { main: target.exports, servers };
}

test('公开主题均在扩展清单绑定到实际入口，原生事件进入当前服务', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'));
    const { main, servers } = createMainHarness();
    for (const message of SUPPORTED_BROADCASTS) {
        const methods = manifest.contributions.messages[message]?.methods;
        assert.equal(methods?.length, 1, `${message} 缺少唯一扩展处理器`);
        assert.equal(typeof main.methods[methods[0]], 'function', `${message} 处理器不存在`);
    }
    main.load();
    try {
        main.methods[manifest.contributions.messages['scene:ready'].methods[0]]('scene-1', { ready: true });
        main.methods[manifest.contributions.messages['asset-db:asset-change'].methods[0]]('db://assets/icon.png');
        const result = await servers[0].broadcasts.execute('get_broadcast_log', {});
        assert.equal(result.success, true);
        assert.equal(result.data.count, 2);
        assert.equal(result.data.log[0].message, 'scene:ready');
        assert.deepEqual(result.data.log[0].data, ['scene-1', { ready: true }]);
        assert.equal(result.data.log[1].data, 'db://assets/icon.png');
    } finally {
        main.unload();
    }
});

test('监听开关、未声明主题和日志容量均由当前实例约束', async () => {
    const tool = new BroadcastTools();
    const listen = tool.getTools().find(item => item.name === 'listen_broadcast');
    assert.deepEqual(listen?.inputSchema.properties.messageType.enum, [...SUPPORTED_BROADCASTS]);
    assert.equal((await tool.execute('listen_broadcast', { messageType: 'unknown:event' })).success, false);
    assert.equal((await tool.execute('stop_listening', { messageType: 'scene:ready' })).success, true);
    tool.receiveEditorBroadcast('scene:ready', 'ignored');
    tool.receiveEditorBroadcast('asset-db:asset-add', 'added');
    assert.equal((await tool.execute('get_broadcast_log', { messageType: 'scene:ready' })).data.count, 0);
    assert.equal((await tool.execute('listen_broadcast', { messageType: 'scene:ready' })).success, true);
    for (let index = 0; index < 1001; index += 1) tool.receiveEditorBroadcast('scene:ready', index);
    const recent = await tool.execute('get_broadcast_log', { limit: 2000 });
    assert.ok(recent.data.count <= 1000);
    assert.equal(recent.data.log[recent.data.count - 1].data, 1000);
    const active = await tool.execute('get_active_listeners', {});
    assert.equal(active.data.listeners.find((entry: any) => entry.messageType === 'scene:ready').listenerCount, 1);
    assert.equal((await tool.execute('clear_broadcast_log', {})).data.clearedCount, recent.data.count);
});

test('服务停止、重建和扩展卸载后，事件只进入当前运行实例', async () => {
    const { main, servers } = createMainHarness();
    main.load();
    const first = servers[0];
    main.methods.onSceneReady('before-stop');
    await main.methods.stopServer();
    main.methods.onSceneReady('stopped');
    assert.equal((await first.broadcasts.execute('get_broadcast_log', {})).data.count, 1);
    await main.methods.startServer();
    main.methods.onAssetAdded('after-restart');
    assert.equal((await first.broadcasts.execute('get_broadcast_log', {})).data.count, 2);
    await main.methods.updateSettings({ port: 9528, autoStart: false, enableDebugLog: false, allowedOrigins: [], maxConnections: 10 });
    const second = servers[1];
    main.methods.onSceneReady('new-instance');
    assert.equal((await first.broadcasts.execute('get_broadcast_log', {})).data.count, 2);
    assert.equal((await second.broadcasts.execute('get_broadcast_log', {})).data.count, 1);
    main.unload();
    main.methods.onSceneReady('unloaded');
    assert.equal((await second.broadcasts.execute('get_broadcast_log', {})).data.count, 1);
});
