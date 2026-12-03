import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { MCPServer } from '../mcp-server';
import { ProjectSettingsTools } from '../tools/project-settings-tools';
import { ProjectTools } from '../tools/project-tools';
import { ToolManager } from '../tools/tool-manager';

const project = globalThis as unknown as { Editor?: unknown };
const originalEditor = project.Editor;
const resolutionPath = 'general.designResolution';
const sceneUuid = '6687583b-bfe1-4f5a-948c-652fc3968157';

/** 模拟 Creator 公开消息及其已保存的配置，保留实际调用记录。 */
function editorFixture(onWrite?: (key: string, value: unknown, resolution: Record<string, number | boolean>) => void) {
    const resolution: Record<string, number | boolean> = { width: 1280, height: 720, fitWidth: true, fitHeight: false };
    let layers = [{ name: 'ARENA', value: 1, other: 'preserved' }];
    const writes: Array<[string, unknown]> = [];
    let deny: string | undefined;
    project.Editor = { Message: { request: async (target: string, message: string, category: string, key: string, value: unknown) => {
        if (target === 'server' && message === 'query-port') return 7456;
        assert.equal(target, 'project');
        assert.equal(category, 'project');
        if (message === 'query-config') {
            if (key === resolutionPath) return { ...resolution };
            if (key.startsWith(`${resolutionPath}.`)) return resolution[key.split('.').at(-1)!];
            if (key === 'layer') return layers.map(layer => ({ ...layer }));
            if (key === 'sorting-layer') return { builtin: [] };
        }
        if (message === 'set-config') {
            writes.push([key, value]);
            if (key === deny) return false;
            if (key === 'layer') layers = value as typeof layers;
            else resolution[key.split('.').at(-1)!] = value as number | boolean;
            onWrite?.(key, value, resolution);
            return true;
        }
        assert.fail(`未预期的编辑器消息：${target}/${message}/${key}`);
    } } };
    return { resolution, writes, deny: (key: string) => { deny = key; } };
}

afterEach(() => { project.Editor = originalEditor; });

test('分辨率保存使用已注册的叶子字段，省略的适配选项保持原值', async () => {
    const fixture = editorFixture();
    const tools = new ProjectTools();
    const result = await tools.execute('set_design_resolution', { width: 540, height: 960, fitHeight: true });
    assert.equal(result.success, true);
    assert.deepEqual(result.data, { width: 540, height: 960, fitWidth: true, fitHeight: true });
    assert.deepEqual(fixture.writes, [[`${resolutionPath}.fitHeight`, true], [`${resolutionPath}.width`, 540], [`${resolutionPath}.height`, 960]]);
    assert.deepEqual((await tools.execute('get_design_resolution', {})).data, result.data);
    assert.equal((await tools.execute('set_design_resolution', { width: 0, height: 960 })).success, false);
    assert.equal((await tools.execute('set_design_resolution', { width: 540, height: 960, fitWidth: 'yes' })).success, false);
    assert.equal(fixture.writes.length, 3);
});

test('尺寸部分保存失败后恢复已写字段', async () => {
    const fixture = editorFixture();
    fixture.deny(`${resolutionPath}.height`);
    const result = await new ProjectSettingsTools().execute('set_design_resolution', { width: 540, height: 960, fitHeight: true });
    assert.equal(result.success, false);
    assert.match(result.error ?? '', /designResolution.height/);
    assert.deepEqual(fixture.resolution, { width: 1280, height: 720, fitWidth: true, fitHeight: false });
});

test('最终读回冲突仅恢复本次写入，保留并行的编辑器修改', async () => {
    const fixture = editorFixture((key, value, resolution) => {
        if (key === `${resolutionPath}.height` && value === 960) resolution.width = 800;
    });
    const result = await new ProjectSettingsTools().execute('set_design_resolution', { width: 1280, height: 960 });
    assert.equal(result.success, false);
    assert.match(result.error ?? '', /读回与请求不符/);
    assert.deepEqual(fixture.resolution, { width: 800, height: 720, fitWidth: true, fitHeight: false });
});

test('单层写入持久化掩码且保留其他层，拒绝保留名称和重名', async () => {
    editorFixture();
    const tools = new ProjectSettingsTools();
    const added = await tools.execute('set_user_layer', { bit: 3, name: 'BATTLE_2D' });
    assert.equal(added.success, true);
    assert.deepEqual(added.data.layers, [{ name: 'ARENA', value: 1, other: 'preserved' }, { name: 'BATTLE_2D', value: 8 }]);
    const renamed = await tools.execute('set_user_layer', { bit: 0, name: '平台' });
    assert.equal(renamed.success, true);
    assert.deepEqual(renamed.data.layers[0], { name: '平台', value: 1, other: 'preserved' });
    assert.equal((await tools.execute('set_user_layer', { bit: 4, name: 'BATTLE_2D' })).success, false);
    assert.equal((await tools.execute('set_user_layer', { bit: 4, name: 'UI_2D' })).success, false);
    assert.equal((await tools.execute('set_user_layer', { bit: 20, name: 'OTHER' })).success, false);
});

test('并行请求按顺序读取和写入同一份层列表', async () => {
    editorFixture();
    const tools = new ProjectSettingsTools();
    const [first, second] = await Promise.all([
        tools.execute('set_user_layer', { bit: 1, name: 'WORLD' }),
        tools.execute('set_user_layer', { bit: 2, name: 'BACKGROUND' }),
    ]);
    assert.equal(first.success, true);
    assert.equal(second.success, true);
    assert.deepEqual(second.data.layers.map((layer: { name: string }) => layer.name), ['ARENA', 'WORLD', 'BACKGROUND']);
});

test('预览返回已运行的端口和场景地址，区分未就绪与连接失败', async () => {
    editorFixture();
    const urls: string[] = [];
    const tools = new ProjectSettingsTools(async url => {
        urls.push(url.href);
        return url.pathname.includes('current_scene') ? { status: 404 } : { status: 200, sceneName: 'Arena' };
    });
    const found = await tools.execute('get_preview_info', { sceneUuid });
    assert.equal(found.data.url, `http://127.0.0.1:7456/?scene=${sceneUuid}&autoReload=false`);
    assert.equal(found.data.ready, true);
    const missing = await tools.execute('get_preview_info', {});
    assert.equal(missing.data.reachable, true);
    assert.equal(missing.data.ready, false);
    assert.deepEqual(urls, [`http://127.0.0.1:7456/scene/${sceneUuid}.json`, 'http://127.0.0.1:7456/scene/current_scene.json']);
    assert.equal((await tools.execute('get_preview_info', { sceneUuid: '../settings' })).success, false);
    const unreachable = new ProjectSettingsTools(async () => { throw new Error('连接失败'); });
    assert.equal((await unreachable.execute('get_preview_info', {})).data.reachable, false);
});

test('项目详情使用原生子资源 UUID，禁用设置工具时拒绝直接调用', async () => {
    project.Editor = { Message: { request: async (_target: string, message: string, uuid: string) => {
        if (message === 'query-asset-meta') {
            assert.equal(uuid, 'parent');
            return { subMetas: {
                actual: { uuid: 'parent@actual', importer: 'sprite-frame', imported: true },
                pending: { uuid: 'parent@pending', importer: 'texture', imported: false },
            } };
        }
        assert.equal(message, 'query-url');
        assert.equal(uuid, 'parent@actual');
        return 'db://assets/icon.png/actual';
    } } };
    const tools = new ProjectTools();
    Object.assign(tools, { getAssetInfo: async () => ({ success: true, data: { uuid: 'parent' } }) });
    const details = await tools.execute('get_asset_details', { assetPath: 'db://assets/icon.png' });
    assert.deepEqual(details.data.subAssets, [
        { id: 'actual', uuid: 'parent@actual', type: 'spriteFrame', importer: 'sprite-frame', imported: true, url: 'db://assets/icon.png/actual', suffix: '@actual' },
        { id: 'pending', uuid: 'parent@pending', type: 'texture', importer: 'texture', imported: false, suffix: '@pending' },
    ]);
    const server = new MCPServer({ port: 9527, autoStart: false, enableDebugLog: false, allowedOrigins: [], maxConnections: 10 });
    server.updateEnabledTools([]);
    assert.equal(server.getAvailableTools().some(tool => tool.name === 'project_set_design_resolution'), false);
    assert.match((await server.executeToolCall('project_set_design_resolution', {})).error, /未启用/);
    server.updateEnabledTools([{ category: 'project', name: 'set_design_resolution' }]);
    assert.equal(server.getAvailableTools().some(tool => tool.name === 'project_set_design_resolution'), true);
});

test('已有只读配置获得新查询工具，设置写能力保持关闭', () => {
    const tools = [{ category: 'project', name: 'get_project_settings', enabled: true }];
    const availableTools = new ProjectSettingsTools().getTools().map(tool => ({ ...tool, category: 'project', enabled: true }));
    const manager = Object.assign(Object.create(ToolManager.prototype), {
        availableTools,
        settings: { configurations: [{ tools }] },
        saveSettings() {},
    });
    manager.registerEditorToolOptions();
    assert.equal(tools.find(tool => tool.name === 'get_design_resolution')?.enabled, true);
    assert.equal(tools.find(tool => tool.name === 'set_design_resolution')?.enabled, false);
    assert.equal(tools.find(tool => tool.name === 'set_user_layer')?.enabled, false);
});
