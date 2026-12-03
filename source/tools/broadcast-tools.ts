import { ToolDefinition, ToolResponse, ToolExecutor } from '../types';

/** 由扩展清单静态订阅、可供客户端选择监听的 Creator 广播。 */
export const SUPPORTED_BROADCASTS = [
    'build-worker:ready',
    'build-worker:closed',
    'scene:ready',
    'scene:close',
    'scene:light-probe-edit-mode-changed',
    'scene:light-probe-bounding-box-edit-mode-changed',
    'asset-db:ready',
    'asset-db:close',
    'asset-db:asset-add',
    'asset-db:asset-change',
    'asset-db:asset-delete',
] as const;

/** 记录当前服务实例收到且已启用的编辑器广播。 */
export class BroadcastTools implements ToolExecutor {
    private listeners = new Set<string>(SUPPORTED_BROADCASTS);
    private messageLog: Array<{ message: string; data: any; timestamp: number }> = [];

    /** 声明广播监听和查询工具。 */
    getTools(): ToolDefinition[] {
        return [
            {
                name: 'get_broadcast_log',
                description: 'Get recent broadcast messages log',
                inputSchema: {
                    type: 'object',
                    properties: {
                        limit: {
                            type: 'number',
                            description: 'Number of recent messages to return',
                            default: 50
                        },
                        messageType: {
                            type: 'string',
                            description: 'Filter by message type (optional)'
                        }
                    }
                }
            },
            {
                name: 'listen_broadcast',
                description: 'Start listening for specific broadcast messages',
                inputSchema: {
                    type: 'object',
                    properties: {
                        messageType: {
                            type: 'string',
                            description: 'Declared Creator broadcast message to listen for',
                            enum: [...SUPPORTED_BROADCASTS]
                        }
                    },
                    required: ['messageType']
                }
            },
            {
                name: 'stop_listening',
                description: 'Stop listening for specific broadcast messages',
                inputSchema: {
                    type: 'object',
                    properties: {
                        messageType: {
                            type: 'string',
                            description: 'Message type to stop listening for'
                        }
                    },
                    required: ['messageType']
                }
            },
            {
                name: 'clear_broadcast_log',
                description: 'Clear the broadcast messages log',
                inputSchema: {
                    type: 'object',
                    properties: {}
                }
            },
            {
                name: 'get_active_listeners',
                description: 'Get list of active broadcast listeners',
                inputSchema: {
                    type: 'object',
                    properties: {}
                }
            }
        ];
    }

    /** 将工具请求分派到当前实例的日志与监听状态。 */
    async execute(toolName: string, args: any): Promise<ToolResponse> {
        switch (toolName) {
            case 'get_broadcast_log':
                return await this.getBroadcastLog(args.limit, args.messageType);
            case 'listen_broadcast':
                return await this.listenBroadcast(args.messageType);
            case 'stop_listening':
                return await this.stopListening(args.messageType);
            case 'clear_broadcast_log':
                return await this.clearBroadcastLog();
            case 'get_active_listeners':
                return await this.getActiveListeners();
            default:
                throw new Error(`Unknown tool: ${toolName}`);
        }
    }

    /** 接收扩展清单转发的事件，多个参数按原始顺序保存。 */
    receiveEditorBroadcast(messageType: string, ...args: unknown[]): void {
        if (!this.listeners.has(messageType)) return;
        this.messageLog.push({
            message: messageType,
            data: args.length <= 1 ? args[0] : args,
            timestamp: Date.now(),
        });
        // 保留最近记录并限制长期运行时的内存占用。
        if (this.messageLog.length > 1000) this.messageLog = this.messageLog.slice(-500);
    }

    /** 返回最近日志并支持按消息类型筛选。 */
    private async getBroadcastLog(limit: number = 50, messageType?: string): Promise<ToolResponse> {
        return new Promise((resolve) => {
            let filteredLog = this.messageLog;

            if (messageType) {
                filteredLog = this.messageLog.filter(entry => entry.message === messageType);
            }

            const recentLog = filteredLog.slice(-limit).map(entry => ({
                ...entry,
                timestamp: new Date(entry.timestamp).toISOString()
            }));

            resolve({
                success: true,
                data: {
                    log: recentLog,
                    count: recentLog.length,
                    totalCount: filteredLog.length,
                    filter: messageType || 'all',
                    message: 'Broadcast log retrieved successfully'
                }
            });
        });
    }

    /** 启用扩展清单明确声明的广播。 */
    private async listenBroadcast(messageType: string): Promise<ToolResponse> {
        return new Promise((resolve) => {
            try {
                if (!(SUPPORTED_BROADCASTS as readonly string[]).includes(messageType)) {
                    resolve({ success: false, error: `Unsupported broadcast: ${messageType}` });
                    return;
                }
                if (!this.listeners.has(messageType)) {
                    this.listeners.add(messageType);
                    resolve({
                        success: true,
                        data: {
                            messageType: messageType,
                            message: `Started listening for broadcast: ${messageType}`
                        }
                    });
                } else {
                    resolve({
                        success: true,
                        data: {
                            messageType: messageType,
                            message: `Already listening for broadcast: ${messageType}`
                        }
                    });
                }
            } catch (err: any) {
                resolve({ success: false, error: err.message });
            }
        });
    }

    /** 暂停当前实例对指定广播的记录。 */
    private async stopListening(messageType: string): Promise<ToolResponse> {
        return new Promise((resolve) => {
            try {
                if (this.listeners.has(messageType)) {
                    this.listeners.delete(messageType);
                    resolve({
                        success: true,
                        data: {
                            messageType: messageType,
                            message: `Stopped listening for broadcast: ${messageType}`
                        }
                    });
                } else {
                    resolve({
                        success: true,
                        data: {
                            messageType: messageType,
                            message: `Was not listening for broadcast: ${messageType}`
                        }
                    });
                }
            } catch (err: any) {
                resolve({ success: false, error: err.message });
            }
        });
    }

    /** 清空当前服务实例的日志。 */
    private async clearBroadcastLog(): Promise<ToolResponse> {
        return new Promise((resolve) => {
            const previousCount = this.messageLog.length;
            this.messageLog = [];
            resolve({
                success: true,
                data: {
                    clearedCount: previousCount,
                    message: 'Broadcast log cleared successfully'
                }
            });
        });
    }

    /** 返回当前启用的广播主题。 */
    private async getActiveListeners(): Promise<ToolResponse> {
        return new Promise((resolve) => {
            const activeListeners = Array.from(this.listeners.keys()).map(messageType => ({
                messageType: messageType,
                listenerCount: 1
            }));

            resolve({
                success: true,
                data: {
                    listeners: activeListeners,
                    count: activeListeners.length,
                    message: 'Active listeners retrieved successfully'
                }
            });
        });
    }
}
