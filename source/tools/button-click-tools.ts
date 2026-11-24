import { ToolDefinition, ToolResponse } from '../types';
import { ComponentTools } from './component-tools';
import { ButtonClickOptions, ButtonClickResult } from '../button-click-event';

/** 通过组件类暴露原生点击事件绑定，保留已有组件工具入口。 */
export class ButtonClickTools extends ComponentTools {
    private readonly active = new Set<string>();

    /** 注册原生点击事件的输入契约。 */
    getTools(): ToolDefinition[] {
        return [...super.getTools(), {
            name: 'bind_button_click',
            description: 'Bind a Cocos Button click to a method on a scene component. Appends an event unless index is supplied. Does not call the method.',
            inputSchema: {
                type: 'object',
                properties: {
                    nodeUuid: { type: 'string', description: 'UUID of the node with cc.Button' },
                    targetNodeUuid: { type: 'string', description: 'UUID of the node with the target component' },
                    componentType: { type: 'string', description: 'Registered component class name or class ID' },
                    handler: { type: 'string', description: 'Method of the target component' },
                    customEventData: { type: 'string', description: 'Optional string passed to the click handler' },
                    index: { type: 'integer', minimum: 0, description: 'Replace this existing event slot' },
                },
                required: ['nodeUuid', 'targetNodeUuid', 'componentType', 'handler'],
            },
        }];
    }

    /** 将点击事件调用路由到原生记录流程。 */
    async execute(toolName: string, args: unknown): Promise<ToolResponse> {
        if (toolName !== 'bind_button_click') return super.execute(toolName, args);
        if (!args || typeof args !== 'object') return { success: false, error: '缺少点击事件参数' };
        const options = args as ButtonClickOptions;
        if (typeof options.nodeUuid !== 'string' || !options.nodeUuid.trim()) {
            return { success: false, error: '必须指定按钮节点 UUID' };
        }
        const nodeUuid = options.nodeUuid.trim();
        if (this.active.has(nodeUuid)) return { success: false, error: '此按钮已有正在提交的点击事件' };
        this.active.add(nodeUuid);
        try {
            return await this.bind(options);
        } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        } finally {
            this.active.delete(nodeUuid);
        }
    }

    /** 先在场景进程校验目标，再用 Creator 的撤销记录提交原生事件。 */
    private async bind(options: ButtonClickOptions): Promise<ToolResponse> {
        /** 同一场景脚本用于预检和实际写入。 */
        const run = (apply: boolean): Promise<ButtonClickResult> => Editor.Message.request('scene', 'execute-scene-script', {
            name: 'cocos-mcp-server', method: 'bindButtonClickEvent', args: [options, apply],
        });
        const planned = await run(false);
        if (!planned.success || !planned.data.changed) return planned;

        const token = await Editor.Message.request('scene', 'begin-recording', planned.data.nodeUuid);
        if (typeof token !== 'string' || !token) throw new Error('Creator 未返回点击事件的撤销记录');
        let applied: ButtonClickResult;
        try {
            applied = await run(true);
        } catch (error) {
            await Editor.Message.request('scene', 'cancel-recording', token);
            throw error;
        }
        if (!applied.success || !applied.data.changed) {
            await Editor.Message.request('scene', 'cancel-recording', token);
            return applied;
        }
        const recorded = await Editor.Message.request('scene', 'end-recording', token);
        if (recorded === false) throw new Error('点击事件已修改，但 Creator 未提交撤销记录，请检查当前编辑页');
        return applied;
    }
}
