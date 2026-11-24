import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PrefabSceneManager, saveFocusedPrefab } from '../prefab-edit-scene';
import { PrefabEditTools } from '../tools/prefab-edit-save';

/** 模拟切换焦点，核对原生保存只接收当前编辑目标。 */
test('场景进程按目标 UUID 保存当前预制体', async () => {
    const uuid = 'target-uuid';
    const saved: string[] = [];
    const manager: PrefabSceneManager & { curFocus: string } = {
        useMultipleEdit: true,
        curFocus: uuid,
        getStashScene: () => ({ uuid, loaded: true }),
        saveScene: async target => { saved.push(target); return true; },
    };
    const facadeManager = { getCurrentFacade() { throw new Error('多场景模式不走单编辑模式'); } };
    manager.curFocus = 'other';
    assert.equal(await saveFocusedPrefab(uuid, manager, facadeManager), false);
    assert.deepEqual(saved, []);
    manager.curFocus = uuid;
    assert.equal(await saveFocusedPrefab(uuid, manager, facadeManager), true);
    assert.deepEqual(saved, [uuid]);
});

/** 模拟单预制体模式在异步检查期间切换页签，以及原生保存成功后清除修改标记。 */
test('单预制体模式核对编辑状态并在保存后确认未保存标记', async () => {
    const uuid = 'target-uuid';
    let focus = uuid;
    let dirty = true;
    let switchFocus = true;
    let saves = 0;
    const singleManager: PrefabSceneManager = {
        useMultipleEdit: false, curFocus: '', getStashScene: () => undefined, saveScene: async () => false,
    };
    const facade = {
        queryMode: () => 'prefab',
        queryCurrentSceneUuid: () => focus,
        async querySceneDirty() {
            if (switchFocus) focus = 'other';
            return dirty;
        },
        async saveScene(asNew: false) {
            assert.equal(asNew, false);
            saves++;
            dirty = false;
            return undefined;
        },
    };
    const facadeManager = { getCurrentFacade: () => facade };
    assert.equal(await saveFocusedPrefab(uuid, singleManager, facadeManager), false);
    assert.equal(saves, 0);
    switchFocus = false;
    focus = uuid;
    assert.equal(await saveFocusedPrefab(uuid, singleManager, facadeManager), true);
    assert.equal(await saveFocusedPrefab(uuid, singleManager, facadeManager), true);
    assert.equal(saves, 1);
});

/** 在隔离目录模拟场景脚本写盘，核对 MCP 请求和预制体根引用。 */
test('独立预制体保存请求和资源回读', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-prefab-edit-'));
    const oldEditor = (globalThis as any).Editor;
    const url = 'db://assets/Test.prefab';
    const uuid = 'target-uuid';
    const file = path.join(directory, 'assets', 'Test.prefab');
    const document = [{ __type__: 'cc.Prefab', data: { __id__: 1 } }, { __type__: 'cc.Node', _name: 'Edited' }];
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, '[]');
    fs.writeFileSync(`${file}.meta`, JSON.stringify({ uuid }));
    let calls = 0;
    let result = true;
    let content = JSON.stringify(document);
    let registeredUrl = url;
    try {
        (globalThis as any).Editor = {
            Project: { path: directory },
            Message: { request: async (channel: string, method: string, args: unknown) => {
                if (channel === 'asset-db') {
                    assert.equal(method, 'query-asset-info');
                    assert.equal(args, uuid);
                    return { uuid, url: registeredUrl };
                }
                calls++;
                assert.equal(channel, 'scene');
                assert.equal(method, 'execute-scene-script');
                assert.deepEqual(args, { name: 'cocos-mcp-server', method: 'saveFocusedPrefab', args: [uuid] });
                if (result) fs.writeFileSync(file, content);
                return result;
            } },
        };
        const tools = new PrefabEditTools();
        for (const prefabPath of ['db://assets/Missing.prefab', 'db://assets/../Test.prefab', file]) {
            assert.equal((await tools.execute('save_prefab', { prefabPath })).success, false);
        }
        registeredUrl = 'db://assets/Original.prefab';
        assert.equal((await tools.execute('save_prefab', { prefabPath: url })).success, false);
        assert.equal(calls, 0);
        registeredUrl = url;
        assert.equal((await tools.execute('save_prefab', { prefabPath: url })).success, true);
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), document);
        result = false;
        assert.equal((await tools.execute('save_prefab', { prefabPath: url })).success, false);
        result = true;
        content = '[]';
        assert.equal((await tools.execute('save_prefab', { prefabPath: url })).success, false);
        assert.equal(calls, 3);
    } finally {
        (globalThis as any).Editor = oldEditor;
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
