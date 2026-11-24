import * as fs from 'fs';
import * as AssetDB from '../asset-db-wrapper';
import { ToolDefinition, ToolResponse } from '../types';
import { PrefabTools } from './prefab-tools';

// 原生保存以资源 UUID 定位，只互斥同一资源的请求。
const saving = new Set<string>();

/** 提供独立预制体编辑模式的保存操作。 */
export class PrefabEditTools extends PrefabTools {
    /** 在现有实例操作之外声明独立编辑模式的保存入口。 */
    getTools(): ToolDefinition[] {
        return [...super.getTools(), {
            name: 'save_prefab',
            description: 'Save the currently focused prefab in dedicated prefab editing mode',
            inputSchema: {
                type: 'object',
                properties: { prefabPath: { type: 'string', description: 'AssetDB URL of the prefab currently being edited, e.g. db://assets/prefabs/Example.prefab' } },
                required: ['prefabPath'],
            },
        }];
    }

    /** 只拦截独立编辑模式保存，保留预制体实例操作原有行为。 */
    async execute(toolName: string, args: any): Promise<ToolResponse> {
        if (toolName !== 'save_prefab') return super.execute(toolName, args);
        return saveEditedPrefab(args?.prefabPath);
    }
}

/** 核对焦点资源后调用 Creator 的当前编辑页保存流程。 */
async function saveEditedPrefab(prefabPath: unknown): Promise<ToolResponse> {
    try {
        const url = typeof prefabPath === 'string' ? prefabPath.trim() : '';
        if (!url.startsWith('db://assets/') || url.includes('\\') || url.split('/').some(segment => segment === '..' || segment === '.')) {
            throw new Error('prefabPath 必须是项目预制体的 AssetDB URL');
        }
        const asset = await AssetDB.queryAssetInfo(url);
        if (asset.type !== 'cc.Prefab' || typeof asset.uuid !== 'string' || !asset.uuid.trim()) {
            throw new Error('目标资源必须是具有有效 UUID 的预制体');
        }
        // 带原始 .meta 的磁盘副本也可能有同一 UUID，因此还要核对 Creator 实际登记的 URL。
        const registered = await Editor.Message.request('asset-db', 'query-asset-info', asset.uuid);
        if (registered?.uuid !== asset.uuid || registered.url !== url) {
            throw new Error('Creator 的资源数据库未登记此预制体 URL');
        }
        if (saving.has(asset.uuid)) throw new Error('已有此预制体的保存请求正在执行');
        saving.add(asset.uuid);
        try {
            const result: unknown = await Editor.Message.request('scene', 'execute-scene-script', {
                name: 'cocos-mcp-server', method: 'saveFocusedPrefab', args: [asset.uuid],
            });
            if (result !== true) throw new Error('当前未编辑目标预制体，或编辑器未确认保存成功');

            // 回读资源类型和根节点引用，检查原生保存产生的资源仍可识别。
            const saved = await AssetDB.queryAssetInfo(asset.url);
            const content = fs.readFileSync(AssetDB.dbUrlToFsPath(asset.url), 'utf8');
            const document = JSON.parse(content);
            const rootIndex = document?.[0]?.data?.__id__;
            if (saved.type !== 'cc.Prefab' || saved.uuid !== asset.uuid || !Array.isArray(document)
                || document[0]?.__type__ !== 'cc.Prefab' || !Number.isInteger(rootIndex)
                || document[rootIndex]?.__type__ !== 'cc.Node') {
                throw new Error('保存后的资源校验失败，请检查预制体');
            }
            return { success: true, data: { uuid: asset.uuid, prefabPath: asset.url }, message: 'Prefab saved successfully' };
        } finally {
            saving.delete(asset.uuid);
        }
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
}
