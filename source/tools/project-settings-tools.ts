import { get } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { ToolDefinition, ToolExecutor, ToolResponse } from '../types';
import { queryEditorServerPort } from './server-tools';

/** 项目设置的公开路径，以及 Creator 保留的内置层名。 */
const DESIGN_PATH = 'general.designResolution';
const BUILTIN_LAYERS = new Set(['NONE', 'IGNORE_RAYCAST', 'GIZMOS', 'EDITOR', 'UI_3D', 'SCENE_GIZMO', 'UI_2D', 'PROFILER', 'DEFAULT', 'ALL']);
const SCENE_UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

/** 需要遵守现有工具配置和工具组开关的项目设置写入口。 */
export const PROJECT_SETTINGS_WRITE_NAMES = ['set_design_resolution', 'set_user_layer'] as const;

/** 项目的设计尺寸和适配策略。 */
interface DesignResolution {
    width: number;
    height: number;
    fitWidth: boolean;
    fitHeight: boolean;
}

/** Creator 保存层的名称与掩码，非位序号。 */
interface UserLayer {
    name: string;
    value: number;
}

/** 单个已验证的配置变化，用于按顺序提交和按条件恢复。 */
interface ConfigChange {
    key: string;
    before: unknown;
    after: unknown;
}

/** 最小本地 HTTP 探测结果，用于区分端口可达与场景可读取。 */
interface PreviewProbe {
    status: number;
    sceneName?: string;
}

/** 读取 MCP 请求或编辑器数据中的普通对象字段。 */
function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** 校验正整数尺寸，避免 JS 数值在 Creator 侧被截断。 */
function isDimension(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** 请求 Creator 的场景预览数据，限制连接时间和探测的读取量。 */
async function probePreview(url: URL): Promise<PreviewProbe> {
    return new Promise((resolve, reject) => {
        const request = get(url, response => {
            const status = response.statusCode ?? 0;
            if (status !== 200) {
                response.resume();
                resolve({ status });
                return;
            }
            let head = '';
            response.setEncoding('utf8');
            response.on('data', (chunk: string) => {
                head += chunk;
                // 场景名位于 SceneAsset 开头，读取该段即可核实返回内容并释放连接。
                const sceneAsset = /^\s*\[\s*\{\s*"__type__"\s*:\s*"cc\.SceneAsset"\s*,\s*"_name"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(head);
                if (sceneAsset || head.length >= 16384) {
                    try {
                        resolve({ status, sceneName: sceneAsset ? JSON.parse(sceneAsset[1]) : undefined });
                    } catch {
                        resolve({ status });
                    }
                    response.destroy();
                }
            });
            response.on('end', () => resolve({ status }));
            response.on('error', reject);
        });
        const timeout = setTimeout(() => request.destroy(new Error('Creator 预览响应超时')), 3000);
        request.once('close', () => clearTimeout(timeout));
        request.on('error', reject);
    });
}

/** 从编辑器读写有明确结构的项目设置，并发现可读取的本地场景预览。 */
export class ProjectSettingsTools implements ToolExecutor {
    private pendingWrite: Promise<unknown> = Promise.resolve();

    /** 默认使用本地预览探测，测试可替换 HTTP 边界。 */
    constructor(private readonly probe: (url: URL) => Promise<PreviewProbe> = probePreview) {}

    /** 声明项目设置与预览工具的公开校验参数。 */
    getTools(): ToolDefinition[] {
        return [
            { name: 'get_design_resolution', description: 'Read the Creator project design resolution and fit options', inputSchema: { type: 'object', properties: {} } },
            {
                name: 'set_design_resolution', description: 'Save and read back the Creator project design resolution and optional fit settings',
                inputSchema: {
                    type: 'object', properties: {
                        width: { type: 'integer', minimum: 1 }, height: { type: 'integer', minimum: 1 },
                        fitWidth: { type: 'boolean' }, fitHeight: { type: 'boolean' },
                    }, required: ['width', 'height'], additionalProperties: false,
                },
            },
            { name: 'get_render_layers', description: 'Read configured user layers and sorting layers', inputSchema: { type: 'object', properties: {} } },
            {
                name: 'set_user_layer', description: 'Set a named Creator user layer in a single slot and read back the saved bitmask',
                inputSchema: {
                    type: 'object', properties: { bit: { type: 'integer', minimum: 0, maximum: 19 }, name: { type: 'string', minLength: 1 } },
                    required: ['bit', 'name'], additionalProperties: false,
                },
            },
            {
                name: 'get_preview_info', description: 'Discover the current Creator server port and verify that a scene is available for local browser preview',
                inputSchema: { type: 'object', properties: { sceneUuid: { type: 'string', description: 'Scene asset UUID. Defaults to the current scene.' } }, additionalProperties: false },
            },
        ];
    }

    /** 将可选参数归一化，统一转换编辑器错误为工具结果。 */
    async execute(toolName: string, args: unknown): Promise<ToolResponse> {
        const input = asRecord(args);
        try {
            switch (toolName) {
                case 'get_design_resolution':
                    await this.pendingWrite;
                    return { success: true, data: await this.readResolution() };
                case 'set_design_resolution':
                    return await this.queueWrite(() => this.setResolution(input));
                case 'get_render_layers':
                    await this.pendingWrite;
                    return { success: true, data: { layers: await this.readLayers(), sortingLayers: await this.queryConfig('sorting-layer') } };
                case 'set_user_layer':
                    return await this.queueWrite(() => this.setLayer(input));
                case 'get_preview_info':
                    return await this.getPreview(input.sceneUuid);
                default:
                    return { success: false, error: `未知项目设置工具：${toolName}` };
            }
        } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
    }

    /** 防止多个 MCP 写入交错操作同一个 Creator 项目。 */
    private queueWrite(operation: () => Promise<ToolResponse>): Promise<ToolResponse> {
        const result = this.pendingWrite.then(operation);
        this.pendingWrite = result.catch(() => undefined);
        return result;
    }

    /** 通过 Creator 公开消息读取项目内建配置。 */
    private async queryConfig(key: string): Promise<unknown> {
        return Editor.Message.request('project', 'query-config', 'project', key);
    }

    /** 使用编辑器默认值合并后的项目尺寸和适配选项。 */
    private async readResolution(): Promise<DesignResolution> {
        const value = asRecord(await this.queryConfig(DESIGN_PATH));
        const { width, height, fitWidth, fitHeight } = value;
        if (!isDimension(width) || !isDimension(height) || typeof fitWidth !== 'boolean' || typeof fitHeight !== 'boolean') {
            throw new Error('Creator 未返回有效的项目设计分辨率');
        }
        return { width, height, fitWidth, fitHeight };
    }

    /** 按 Creator 注册的叶子字段保存，并保留调用方省略的适配选项。 */
    private async setResolution(input: Record<string, unknown>): Promise<ToolResponse> {
        const { width, height, fitWidth, fitHeight } = input;
        if (!isDimension(width) || !isDimension(height)) throw new Error('设计分辨率必须是正整数');
        if ((fitWidth !== undefined && typeof fitWidth !== 'boolean') || (fitHeight !== undefined && typeof fitHeight !== 'boolean')) {
            throw new Error('屏幕适配选项必须是布尔值');
        }
        const before = await this.readResolution();
        const after = { width, height, fitWidth: fitWidth ?? before.fitWidth, fitHeight: fitHeight ?? before.fitHeight };
        const fields = ['fitWidth', 'fitHeight', 'width', 'height'] as const;
        const changes = fields.map(field => ({ key: `${DESIGN_PATH}.${field}`, before: before[field], after: after[field] }));
        const current = await this.applyConfig(changes, async () => {
            const saved = await this.readResolution();
            if (!isDeepStrictEqual(saved, after)) throw new Error('项目设计分辨率读回与请求不符');
            return saved;
        });
        return { success: true, data: current };
    }

    /** 读取编辑器定义的项目层列表，保留未编辑的其他字段。 */
    private async readLayers(): Promise<UserLayer[]> {
        const current = await this.queryConfig('layer');
        if (!Array.isArray(current) || current.some(row => typeof row?.name !== 'string' || !Number.isInteger(row.value))) {
            throw new Error('Creator 未返回有效的项目层列表');
        }
        return current;
    }

    /** 仅更新要求的用户层位，保留其他层和现有条目的属性。 */
    private async setLayer(input: Record<string, unknown>): Promise<ToolResponse> {
        const { bit } = input;
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        if (typeof bit !== 'number' || !Number.isInteger(bit) || bit < 0 || bit > 19) throw new Error('项目层位须为 0 至 19 的整数');
        if (!name || BUILTIN_LAYERS.has(name) || name in Object.prototype) throw new Error('项目层名称为空或为 Creator 保留名称');
        const value = 1 << bit;
        const before = await this.readLayers();
        if (before.some(layer => layer.name === name && layer.value !== value)) throw new Error('项目层名称已被其他层占用');
        const index = before.findIndex(layer => layer.value === value);
        const after = before.slice();
        if (index === -1) after.push({ name, value });
        else after[index] = { ...after[index], name };
        const layers = await this.applyConfig([{ key: 'layer', before, after }], async () => {
            const saved = await this.readLayers();
            if (!isDeepStrictEqual(saved, after)) throw new Error('项目层列表读回与请求不符');
            return saved;
        });
        return { success: true, data: { name, bit, value, layers } };
    }

    /** 逐项确认保存，失败时只恢复仍等于本次写入值的字段。 */
    private async applyConfig<T>(changes: ConfigChange[], verify: () => Promise<T>): Promise<T> {
        const attempted: ConfigChange[] = [];
        try {
            for (const change of changes) {
                if (isDeepStrictEqual(change.before, change.after)) continue;
                const current = await this.queryConfig(change.key);
                if (!isDeepStrictEqual(current, change.before)) throw new Error(`配置已由其他操作修改：${change.key}`);
                attempted.push(change);
                const accepted = await Editor.Message.request('project', 'set-config', 'project', change.key, change.after);
                if (accepted !== true || !isDeepStrictEqual(await this.queryConfig(change.key), change.after)) {
                    throw new Error(`Creator 未确认配置已保存：${change.key}`);
                }
            }
            return await verify();
        } catch (error) {
            const unresolved: string[] = [];
            for (const change of attempted.reverse()) {
                try {
                    const current = await this.queryConfig(change.key);
                    if (isDeepStrictEqual(current, change.before)) continue;
                    // 遇到同时进行的编辑器操作时保留其结果，并报告该字段需要人工核对。
                    if (!isDeepStrictEqual(current, change.after) ||
                        await Editor.Message.request('project', 'set-config', 'project', change.key, change.before) !== true ||
                        !isDeepStrictEqual(await this.queryConfig(change.key), change.before)) unresolved.push(change.key);
                } catch {
                    unresolved.push(change.key);
                }
            }
            if (unresolved.length) throw new Error(`${error instanceof Error ? error.message : String(error)}。需核对：${unresolved.join(', ')}`);
            throw error;
        }
    }

    /** 使用已运行的本项目服务器，报告页面地址和实际场景就绪状态。 */
    private async getPreview(sceneUuid: unknown): Promise<ToolResponse> {
        if (sceneUuid !== undefined && (typeof sceneUuid !== 'string' || !SCENE_UUID.test(sceneUuid))) {
            throw new Error('sceneUuid 必须是完整的 Creator 场景 UUID');
        }
        const port = await queryEditorServerPort();
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Creator 未返回有效的服务器端口');
        const scene = sceneUuid ?? 'current_scene';
        const root = `http://127.0.0.1:${port}`;
        const url = `${root}/?scene=${encodeURIComponent(scene)}&autoReload=false`;
        const data = { port, url, scene, ready: false };
        try {
            const { status, sceneName } = await this.probe(new URL(`/scene/${encodeURIComponent(scene)}.json`, root));
            return { success: true, data: { ...data, reachable: true, ready: status === 200 && sceneName !== undefined, status, sceneName } };
        } catch (error) {
            return { success: true, data: { ...data, reachable: false, error: error instanceof Error ? error.message : String(error) } };
        }
    }
}
