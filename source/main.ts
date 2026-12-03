import path from 'node:path';
import { readSettings, saveSettings } from './settings';
import { MCPServerSettings } from './types';
import { AIClientTarget, ConfigLocation } from './client-config';
import { loadRuntimeModules, RuntimeModules } from './runtime-modules';
import { CURRENT_EXTENSION_NAME, ensureReloadHelperExtension } from './reload-helper';

let runtimeModules: RuntimeModules | null = null;
let mcpServer: InstanceType<RuntimeModules['MCPServer']> | null = null;
let toolManager: InstanceType<RuntimeModules['ToolManager']>;

/**
 * 获取当前可用的运行时依赖。
 * 扩展被重新启用时会先刷新模块缓存，再重新拉起服务和工具实例。
 */
function getRuntimeModules(): RuntimeModules {
    if (!runtimeModules) {
        runtimeModules = loadRuntimeModules();
    }
    return runtimeModules;
}

/** 配置变动或服务重建后，立即把当前工具开关同步到唯一服务实例。 */
function syncEnabledTools(): void {
    if (mcpServer) mcpServer.updateEnabledTools(toolManager ? toolManager.getEnabledTools() : []);
}

/** 把编辑器广播交给当前服务，服务重建后不保留旧实例引用。 */
function forwardEditorBroadcast(messageType: string, ...args: unknown[]): void {
    if (mcpServer?.getStatus().running) mcpServer.receiveEditorBroadcast(messageType, ...args);
}

export const methods: { [key: string]: (...any: any) => any } = {
    /** 接收编辑器准备好场景的通知。 */
    onSceneReady(...args: unknown[]) { forwardEditorBroadcast('scene:ready', ...args); },
    /** 接收编辑器关闭场景的通知。 */
    onSceneClose(...args: unknown[]) { forwardEditorBroadcast('scene:close', ...args); },
    /** 接收光照探针编辑模式变更。 */
    onLightProbeEditModeChanged(...args: unknown[]) { forwardEditorBroadcast('scene:light-probe-edit-mode-changed', ...args); },
    /** 接收光照探针包围盒编辑模式变更。 */
    onLightProbeBoundingBoxEditModeChanged(...args: unknown[]) { forwardEditorBroadcast('scene:light-probe-bounding-box-edit-mode-changed', ...args); },
    /** 接收资源数据库就绪通知。 */
    onAssetDbReady(...args: unknown[]) { forwardEditorBroadcast('asset-db:ready', ...args); },
    /** 接收资源数据库关闭通知。 */
    onAssetDbClose(...args: unknown[]) { forwardEditorBroadcast('asset-db:close', ...args); },
    /** 接收资源新增通知。 */
    onAssetAdded(...args: unknown[]) { forwardEditorBroadcast('asset-db:asset-add', ...args); },
    /** 接收资源变更通知。 */
    onAssetChanged(...args: unknown[]) { forwardEditorBroadcast('asset-db:asset-change', ...args); },
    /** 接收资源删除通知。 */
    onAssetDeleted(...args: unknown[]) { forwardEditorBroadcast('asset-db:asset-delete', ...args); },
    /** 接收构建工作进程就绪通知。 */
    onBuildWorkerReady(...args: unknown[]) { forwardEditorBroadcast('build-worker:ready', ...args); },
    /** 接收构建工作进程关闭通知。 */
    onBuildWorkerClosed(...args: unknown[]) { forwardEditorBroadcast('build-worker:closed', ...args); },

    openPanel() {
        Editor.Panel.open('cocos-mcp-server');
    },

    /** 启动当前服务前同步配置，防止使用失效的工具列表。 */
    async startServer() {
        if (mcpServer) {
            syncEnabledTools();
            await mcpServer.start();
        } else {
            console.warn('[MCP] mcpServer is not initialized');
        }
    },

    async stopServer() {
        if (mcpServer) {
            mcpServer.stop();
        } else {
            console.warn('[MCP] mcpServer is not initialized');
        }
    },

    getServerStatus() {
        const status = mcpServer ? mcpServer.getStatus() : { running: false, port: 0, clients: 0 };
        const settings = mcpServer ? mcpServer.getSettings() : readSettings();
        return {
            ...status,
            settings,
        };
    },

    /** 重建服务时先恢复工具开关，再允许服务监听请求。 */
    async updateSettings(settings: MCPServerSettings) {
        const { MCPServer } = getRuntimeModules();
        saveSettings(settings);
        if (mcpServer) {
            mcpServer.stop();
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        mcpServer = new MCPServer(settings);
        syncEnabledTools();
        await mcpServer.start();
        return { success: true, port: settings.port, running: true };
    },

    getToolsList() {
        return mcpServer ? mcpServer.getAvailableTools() : [];
    },

    /** 返回与当前开关一致的工具列表。 */
    getFilteredToolsList() {
        if (!mcpServer) {
            return [];
        }

        const enabledTools = toolManager.getEnabledTools();
        syncEnabledTools();

        return mcpServer.getFilteredTools(enabledTools);
    },

    async getServerSettings() {
        return mcpServer ? mcpServer.getSettings() : readSettings();
    },

    async getSettings() {
        return mcpServer ? mcpServer.getSettings() : readSettings();
    },

    async getToolManagerState() {
        return toolManager.getToolManagerState();
    },

    /** 新配置会成为当前配置，创建后同步服务。 */
    async createToolConfiguration(name: string, description?: string) {
        try {
            const config = toolManager.createConfiguration(name, description);
            syncEnabledTools();
            return { success: true, id: config.id, config };
        } catch (error: any) {
            throw new Error(`Create configuration failed: ${error.message}`);
        }
    },

    /** 更新配置后重新读取当前选择，确保开关即时生效。 */
    async updateToolConfiguration(configId: string, updates: any) {
        try {
            const config = toolManager.updateConfiguration(configId, updates);
            syncEnabledTools();
            return config;
        } catch (error: any) {
            throw new Error(`Update configuration failed: ${error.message}`);
        }
    },

    /** 删除当前配置可能切换到其他配置，需重新同步。 */
    async deleteToolConfiguration(configId: string) {
        try {
            toolManager.deleteConfiguration(configId);
            syncEnabledTools();
            return { success: true };
        } catch (error: any) {
            throw new Error(`Delete configuration failed: ${error.message}`);
        }
    },

    /** 切换配置后立即更新已有服务实例。 */
    async setCurrentToolConfiguration(configId: string) {
        try {
            toolManager.setCurrentConfiguration(configId);
            syncEnabledTools();
            return { success: true };
        } catch (error: any) {
            throw new Error(`Set current configuration failed: ${error.message}`);
        }
    },

    /** 修改单项工具开关并同步服务。 */
    async updateToolStatus(category: string, toolName: string, enabled: boolean) {
        try {
            const currentConfig = toolManager.getCurrentConfiguration();
            if (!currentConfig) {
                throw new Error('No current configuration');
            }

            toolManager.updateToolStatus(currentConfig.id, category, toolName, enabled);

            syncEnabledTools();

            return { success: true };
        } catch (error: any) {
            throw new Error(`Update tool status failed: ${error.message}`);
        }
    },

    /** 批量修改工具开关并同步服务。 */
    async updateToolStatusBatch(updates: any[]) {
        try {
            console.log('[Main] updateToolStatusBatch called with updates count:', updates ? updates.length : 0);

            const currentConfig = toolManager.getCurrentConfiguration();
            if (!currentConfig) {
                throw new Error('No current configuration');
            }

            toolManager.updateToolStatusBatch(currentConfig.id, updates);

            syncEnabledTools();

            return { success: true };
        } catch (error: any) {
            throw new Error(`Batch update tool status failed: ${error.message}`);
        }
    },

    async exportToolConfiguration(configId: string) {
        try {
            return { configJson: toolManager.exportConfiguration(configId) };
        } catch (error: any) {
            throw new Error(`Export configuration failed: ${error.message}`);
        }
    },

    async importToolConfiguration(configJson: string) {
        try {
            return toolManager.importConfiguration(configJson);
        } catch (error: any) {
            throw new Error(`Import configuration failed: ${error.message}`);
        }
    },

    async getEnabledTools() {
        return toolManager.getEnabledTools();
    },

    async configureAIClient(target: AIClientTarget, location: ConfigLocation) {
        const { configureAIClients } = getRuntimeModules();
        const result = configureAIClients(target, location);

        if (result.success) {
            console.log(`[MCP] AI client configuration updated: ${result.message}`);
        } else {
            console.warn(`[MCP] AI client configuration failed: ${result.error}`);
        }

        return result;
    },
};

/** 加载插件并以当前工具配置启动服务。 */
export function load() {
    console.log('Cocos MCP Server extension loaded');

    try {
        const currentExtensionPath = Editor.Package.getPath(CURRENT_EXTENSION_NAME)
            || path.resolve(__dirname, '..');

        // 主扩展每次加载时都主动确保辅助扩展已注册并启用，避免后续自重载时缺少外部执行者。
        ensureReloadHelperExtension(currentExtensionPath, {
            getExtensionPath: (helperExtensionName: string) => Editor.Package.getPath(helperExtensionName),
            registerExtension: (helperExtensionPath: string) => Editor.Package.register(helperExtensionPath),
            enableExtension: (helperExtensionPath: string) => Editor.Package.enable(helperExtensionPath),
        });
    } catch (error) {
        console.warn('[MCP] Failed to ensure reload helper extension:', error);
    }

    runtimeModules = loadRuntimeModules();
    const { MCPServer, ToolManager } = runtimeModules;

    toolManager = new ToolManager();

    const settings = readSettings();
    mcpServer = new MCPServer(settings);

    syncEnabledTools();

    mcpServer.start().catch((err) => {
        console.error('Failed to auto-start MCP server:', err);
    });
}

export function unload() {
    if (mcpServer) {
        mcpServer.stop();
        mcpServer = null;
    }
    runtimeModules = null;
}
