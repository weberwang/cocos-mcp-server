import assert from 'node:assert/strict';
import { test } from 'node:test';
import { queryAssetMeta, queryAssetReferences } from '../asset-db-wrapper';
import { AssetAdvancedTools } from '../tools/asset-advanced-tools';

/** 通过模拟原生消息核对 URL、资源身份和工具路由的完整调用。 */
test('读取原生元数据及资源和脚本的直接引用', async () => {
    const original = (globalThis as any).Editor;
    const calls: unknown[][] = [];
    const url = 'db://assets/hero.png';
    const uuid = '13d25af1-e52e-43d1-b528-3a9ef684295c';
    const meta = {
        uuid,
        importer: 'image',
        subMetas: {
            arbitraryId: { uuid: `${uuid}@actual`, importer: 'sprite-frame', userData: { source: 'imported' } },
        },
    };
    let failure = '';
    let invalidResult = false;
    (globalThis as any).Editor = {
        Message: {
            request: async (target: string, method: string, ...args: unknown[]) => {
                calls.push([target, method, ...args]);
                assert.equal(target, 'asset-db');
                if (method === failure) throw new Error(`消息失败：${method}`);
                if (method === 'query-uuid') return args[0] === url ? uuid : null;
                if (method === 'query-asset-meta') return args[0] === uuid ? meta : null;
                if (method === 'query-asset-info') return args[0] === uuid ? { uuid } : null;
                if (method === 'query-asset-dependencies') return ['dep-uuid', 'script-uuid'];
                if (method === 'query-asset-users') return invalidResult ? null : ['user-uuid'];
                throw new Error(`未预期的消息：${method}`);
            },
        },
    };

    try {
        assert.deepEqual(await queryAssetMeta(url), meta);
        assert.deepEqual(calls.splice(0), [
            ['asset-db', 'query-uuid', url],
            ['asset-db', 'query-asset-meta', uuid],
        ]);
        assert.deepEqual(await queryAssetMeta(uuid), meta);
        assert.deepEqual(calls.splice(0), [['asset-db', 'query-asset-meta', uuid]]);

        const tools = new AssetAdvancedTools();
        const metaTool = tools.getTools().find((item) => item.name === 'query_asset_meta');
        const referenceTool = tools.getTools().find((item) => item.name === 'get_asset_dependencies');
        assert.ok(metaTool);
        assert.deepEqual(metaTool.inputSchema.required, ['urlOrUUID']);
        assert.deepEqual(referenceTool?.inputSchema.properties.direction.enum, ['dependents', 'dependencies', 'both']);
        assert.deepEqual(await tools.execute('query_asset_meta', { urlOrUUID: url }), { success: true, data: meta });
        calls.length = 0;
        const response = await tools.execute('get_asset_dependencies', { urlOrUUID: url, direction: 'both' });
        assert.deepEqual(response, {
            success: true,
            data: { uuid, direction: 'both', scope: 'direct', dependencies: ['dep-uuid', 'script-uuid'], dependents: ['user-uuid'] },
        });
        assert.deepEqual(calls.splice(0), [
            ['asset-db', 'query-uuid', url],
            ['asset-db', 'query-asset-info', uuid],
            ['asset-db', 'query-asset-dependencies', uuid, 'all'],
            ['asset-db', 'query-asset-users', uuid, 'all'],
        ]);

        assert.deepEqual(await queryAssetReferences(uuid, 'dependents'), {
            uuid, direction: 'dependents', scope: 'direct', dependents: ['user-uuid'],
        });
        assert.deepEqual(calls.splice(0), [
            ['asset-db', 'query-asset-info', uuid], ['asset-db', 'query-asset-users', uuid, 'all'],
        ]);
        assert.deepEqual(await queryAssetReferences(uuid), {
            uuid, direction: 'dependencies', scope: 'direct', dependencies: ['dep-uuid', 'script-uuid'],
        });
        await assert.rejects(() => queryAssetMeta('db://assets/missing.png'), /UUID 不存在/);
        await assert.rejects(() => queryAssetMeta('missing-uuid'), /元数据不存在/);
        await assert.rejects(() => queryAssetReferences('missing-uuid'), /资源不存在/);
        await assert.rejects(() => queryAssetReferences(uuid, 'invalid' as any), /方向无效/);

        failure = 'query-asset-users';
        const failed = await tools.execute('get_asset_dependencies', { urlOrUUID: uuid, direction: 'both' });
        assert.equal(failed.success, false);
        assert.match(failed.error || '', /消息失败：query-asset-users/);
        failure = '';
        invalidResult = true;
        const invalid = await tools.execute('get_asset_dependencies', { urlOrUUID: uuid, direction: 'dependents' });
        assert.equal(invalid.success, false);
        assert.match(invalid.error || '', /返回无效结果/);
        invalidResult = false;
        failure = 'query-asset-meta';
        const metaFailure = await tools.execute('query_asset_meta', { urlOrUUID: uuid });
        assert.equal(metaFailure.success, false);
        assert.match(metaFailure.error || '', /消息失败：query-asset-meta/);
    } finally {
        (globalThis as any).Editor = original;
    }
});
