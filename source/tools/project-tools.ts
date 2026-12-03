import { ToolDefinition, ToolResponse, ToolExecutor, ProjectInfo, AssetInfo } from '../types';
import * as fs from 'fs';
import * as path from 'path';
import { getPageArgs, paginate } from '../paging';
import * as AssetDB from '../asset-db-wrapper';
import { BUILD_TOOL_NAMES } from './build-platforms';
import { ProjectBuildTools } from './project-build-tools';
import { ProjectSettingsTools } from './project-settings-tools';

/** 管理项目资源以及各平台工程的导出工具。 */
export class ProjectTools implements ToolExecutor {
    private readonly projectBuild = new ProjectBuildTools();
    private readonly projectSettings = new ProjectSettingsTools();
    /** 列出项目工具，并合并工程导出、项目设置和预览工具。 */
    getTools(): ToolDefinition[] {
        return [
            ...this.projectBuild.getTools(),
            ...this.projectSettings.getTools(),
            {
                name: 'run_project',
                description: 'Run the project in preview mode',
                inputSchema: {
                    type: 'object',
                    properties: {
                        platform: {
                            type: 'string',
                            description: 'Target platform',
                            enum: ['browser', 'simulator', 'preview'],
                            default: 'browser'
                        }
                    }
                }
            },
            {
                name: 'build_project',
                description: 'Open the build panel; use export_android_project or export_platform_project to queue an export',
                inputSchema: {
                    type: 'object',
                    properties: {
                        platform: {
                            type: 'string',
                            description: 'Build platform',
                            enum: ['web-mobile', 'web-desktop', 'ios', 'android', 'windows', 'mac']
                        },
                        debug: {
                            type: 'boolean',
                            description: 'Debug build',
                            default: true
                        }
                    },
                    required: ['platform']
                }
            },
            {
                name: 'get_project_info',
                description: 'Get project information',
                inputSchema: {
                    type: 'object',
                    properties: {}
                }
            },
            {
                name: 'get_project_settings',
                description: 'Get project settings',
                inputSchema: {
                    type: 'object',
                    properties: {
                        category: {
                            type: 'string',
                            description: 'Settings category',
                            enum: ['general', 'physics', 'render', 'assets'],
                            default: 'general'
                        }
                    }
                }
            },
            {
                name: 'refresh_assets',
                description: 'Refresh asset database',
                inputSchema: {
                    type: 'object',
                    properties: {
                        folder: {
                            type: 'string',
                            description: 'Specific folder to refresh (optional)'
                        }
                    }
                }
            },
            {
                name: 'import_asset',
                description: 'Import an asset file',
                inputSchema: {
                    type: 'object',
                    properties: {
                        sourcePath: {
                            type: 'string',
                            description: 'Source file path'
                        },
                        targetFolder: {
                            type: 'string',
                            description: 'Target folder in assets'
                        }
                    },
                    required: ['sourcePath', 'targetFolder']
                }
            },
            {
                name: 'get_asset_info',
                description: 'Get asset information',
                inputSchema: {
                    type: 'object',
                    properties: {
                        assetPath: {
                            type: 'string',
                            description: 'Asset path (db://assets/...)'
                        }
                    },
                    required: ['assetPath']
                }
            },
            {
                name: 'get_assets',
                description: 'Get assets by type',
                inputSchema: {
                    type: 'object',
                    properties: {
                        type: {
                            type: 'string',
                            description: 'Asset type filter',
                            enum: ['all', 'scene', 'prefab', 'script', 'texture', 'material', 'mesh', 'audio', 'animation'],
                            default: 'all'
                        },
                        folder: {
                            type: 'string',
                            description: 'Folder to search in',
                            default: 'db://assets'
                        }
                    }
                }
            },
            {
                name: 'get_build_settings',
                description: 'Read builder worker readiness; use the export status tools for individual build tasks',
                inputSchema: {
                    type: 'object',
                    properties: {}
                }
            },
            {
                name: 'open_build_panel',
                description: 'Open the build panel in the editor',
                inputSchema: {
                    type: 'object',
                    properties: {}
                }
            },
            {
                name: 'check_builder_status',
                description: 'Check if builder worker is ready',
                inputSchema: {
                    type: 'object',
                    properties: {}
                }
            },
            {
                name: 'start_preview_server',
                description: 'Start preview server',
                inputSchema: {
                    type: 'object',
                    properties: {
                        port: {
                            type: 'number',
                            description: 'Preview server port',
                            default: 7456
                        }
                    }
                }
            },
            {
                name: 'stop_preview_server',
                description: 'Stop preview server',
                inputSchema: {
                    type: 'object',
                    properties: {}
                }
            },
            {
                name: 'create_asset',
                description: 'Create a new asset file or folder',
                inputSchema: {
                    type: 'object',
                    properties: {
                        url: {
                            type: 'string',
                            description: 'Asset URL (e.g., db://assets/newfile.json)'
                        },
                        content: {
                            type: 'string',
                            description: 'File content (null for folder)',
                            default: null
                        },
                        overwrite: {
                            type: 'boolean',
                            description: 'Overwrite existing file',
                            default: false
                        }
                    },
                    required: ['url']
                }
            },
            {
                name: 'copy_asset',
                description: 'Copy an asset to another location',
                inputSchema: {
                    type: 'object',
                    properties: {
                        source: {
                            type: 'string',
                            description: 'Source asset URL'
                        },
                        target: {
                            type: 'string',
                            description: 'Target location URL'
                        },
                        overwrite: {
                            type: 'boolean',
                            description: 'Overwrite existing file',
                            default: false
                        }
                    },
                    required: ['source', 'target']
                }
            },
            {
                name: 'move_asset',
                description: 'Move an asset to another location',
                inputSchema: {
                    type: 'object',
                    properties: {
                        source: {
                            type: 'string',
                            description: 'Source asset URL'
                        },
                        target: {
                            type: 'string',
                            description: 'Target location URL'
                        },
                        overwrite: {
                            type: 'boolean',
                            description: 'Overwrite existing file',
                            default: false
                        }
                    },
                    required: ['source', 'target']
                }
            },
            {
                name: 'delete_asset',
                description: 'Delete an asset',
                inputSchema: {
                    type: 'object',
                    properties: {
                        url: {
                            type: 'string',
                            description: 'Asset URL to delete'
                        }
                    },
                    required: ['url']
                }
            },
            {
                name: 'save_asset',
                description: 'Save asset content',
                inputSchema: {
                    type: 'object',
                    properties: {
                        url: {
                            type: 'string',
                            description: 'Asset URL'
                        },
                        content: {
                            type: 'string',
                            description: 'Asset content'
                        }
                    },
                    required: ['url', 'content']
                }
            },
            {
                name: 'reimport_asset',
                description: 'Reimport an asset',
                inputSchema: {
                    type: 'object',
                    properties: {
                        url: {
                            type: 'string',
                            description: 'Asset URL to reimport'
                        }
                    },
                    required: ['url']
                }
            },
            {
                name: 'query_asset_path',
                description: 'Get asset disk path',
                inputSchema: {
                    type: 'object',
                    properties: {
                        url: {
                            type: 'string',
                            description: 'Asset URL'
                        }
                    },
                    required: ['url']
                }
            },
            {
                name: 'query_asset_uuid',
                description: 'Get asset UUID from URL',
                inputSchema: {
                    type: 'object',
                    properties: {
                        url: {
                            type: 'string',
                            description: 'Asset URL'
                        }
                    },
                    required: ['url']
                }
            },
            {
                name: 'query_asset_url',
                description: 'Get asset URL from UUID',
                inputSchema: {
                    type: 'object',
                    properties: {
                        uuid: {
                            type: 'string',
                            description: 'Asset UUID'
                        }
                    },
                    required: ['uuid']
                }
            },
            {
                name: 'find_asset_by_name',
                description: 'Find assets by name (supports partial matching and multiple results)',
                inputSchema: {
                    type: 'object',
                    properties: {
                        name: {
                            type: 'string',
                            description: 'Asset name to search for (supports partial matching)'
                        },
                        exactMatch: {
                            type: 'boolean',
                            description: 'Whether to use exact name matching',
                            default: false
                        },
                        assetType: {
                            type: 'string',
                            description: 'Filter by asset type',
                            enum: ['all', 'scene', 'prefab', 'script', 'texture', 'material', 'mesh', 'audio', 'animation', 'spriteFrame'],
                            default: 'all'
                        },
                        folder: {
                            type: 'string',
                            description: 'Folder to search in',
                            default: 'db://assets'
                        },
                        maxResults: {
                            type: 'number',
                            description: 'Maximum number of results to return',
                            default: 20,
                            minimum: 1,
                            maximum: 100
                        }
                    },
                    required: ['name']
                }
            },
            {
                name: 'get_asset_details',
                description: 'Get detailed asset information including AssetDB sub-assets',
                inputSchema: {
                    type: 'object',
                    properties: {
                        assetPath: {
                            type: 'string',
                            description: 'Asset path (db://assets/...)'
                        },
                        includeSubAssets: {
                            type: 'boolean',
                            description: 'Include sub-assets like spriteFrame, texture',
                            default: true
                        }
                    },
                    required: ['assetPath']
                }
            }
        ];
    }

    /** 将构建和设置请求交给各自的实现，保留项目工具的统一入口。 */
    async execute(toolName: string, args: any): Promise<ToolResponse> {
        if (Object.values(BUILD_TOOL_NAMES).some(name => name === toolName)) {
            return this.projectBuild.execute(toolName, args);
        }
        switch (toolName) {
            case 'get_design_resolution':
            case 'set_design_resolution':
            case 'get_render_layers':
            case 'set_user_layer':
            case 'get_preview_info':
                return await this.projectSettings.execute(toolName, args);
            case 'run_project':
                return await this.runProject(args.platform);
            case 'build_project':
                return await this.buildProject(args);
            case 'get_project_info':
                return await this.getProjectInfo();
            case 'get_project_settings':
                return await this.getProjectSettings(args.category);
            case 'refresh_assets':
                return await this.refreshAssets(args.folder);
            case 'import_asset':
                return await this.importAsset(args.sourcePath, args.targetFolder);
            case 'get_asset_info':
                return await this.getAssetInfo(args.assetPath);
            case 'get_assets':
                const gaResult = await this.getAssets(args.type, args.folder);
                if (gaResult.success && Array.isArray(gaResult.data)) {
                    const { pageSize: ps, cursor: c } = getPageArgs(args);
                    gaResult.data = paginate(gaResult.data, ps, c);
                }
                return gaResult;
            case 'get_build_settings':
                return await this.getBuildSettings();
            case 'open_build_panel':
                return await this.openBuildPanel();
            case 'check_builder_status':
                return await this.checkBuilderStatus();
            case 'start_preview_server':
                return await this.startPreviewServer(args.port);
            case 'stop_preview_server':
                return await this.stopPreviewServer();
            case 'create_asset':
                return await this.createAsset(args.url, args.content, args.overwrite);
            case 'copy_asset':
                return await this.copyAsset(args.source, args.target, args.overwrite);
            case 'move_asset':
                return await this.moveAsset(args.source, args.target, args.overwrite);
            case 'delete_asset':
                return await this.deleteAsset(args.url);
            case 'save_asset':
                return await this.saveAsset(args.url, args.content);
            case 'reimport_asset':
                return await this.reimportAsset(args.url);
            case 'query_asset_path':
                return await this.queryAssetPath(args.url);
            case 'query_asset_uuid':
                return await this.queryAssetUuid(args.url);
            case 'query_asset_url':
                return await this.queryAssetUrl(args.uuid);
            case 'find_asset_by_name':
                const fabResult = await this.findAssetByName(args);
                if (fabResult.success && Array.isArray(fabResult.data)) {
                    const { pageSize: ps, cursor: c } = getPageArgs(args);
                    fabResult.data = paginate(fabResult.data, ps, c);
                }
                return fabResult;
            case 'get_asset_details':
                return await this.getAssetDetails(args.assetPath, args.includeSubAssets);
            default:
                throw new Error(`Unknown tool: ${toolName}`);
        }
    }

    private async runProject(platform: string = 'browser'): Promise<ToolResponse> {
        return new Promise((resolve) => {
            const previewConfig = {
                platform: platform,
                scenes: [] // Will use current scene
            };

            // Note: Preview module is not documented in official API
            // Using fallback approach - open build panel as alternative
            Editor.Message.request('builder', 'open').then(() => {
                resolve({
                    success: true,
                    message: `Build panel opened. Preview functionality requires manual setup.`
                });
            }).catch((err: Error) => {
                resolve({ success: false, error: err.message });
            });
        });
    }

    private async buildProject(args: any): Promise<ToolResponse> {
        return new Promise((resolve) => {
            const buildOptions = {
                platform: args.platform,
                debug: args.debug !== false,
                sourceMaps: args.debug !== false,
                buildPath: `build/${args.platform}`
            };

            // 原有入口仅打开面板，导出任务统一由工程导出工具提交。
            Editor.Message.request('builder', 'open').then(() => {
                resolve({
                    success: true,
                    message: `Build panel opened for ${args.platform}. Please configure and start build manually.`,
                    data: { 
                        platform: args.platform,
                        instruction: "Use the build panel to configure and start the build process"
                    }
                });
            }).catch((err: Error) => {
                resolve({ success: false, error: err.message });
            });
        });
    }

    private async getProjectInfo(): Promise<ToolResponse> {
        return new Promise((resolve) => {
            const info: ProjectInfo = {
                name: Editor.Project.name,
                path: Editor.Project.path,
                uuid: Editor.Project.uuid,
                version: (Editor.Project as any).version || '1.0.0',
                cocosVersion: (Editor as any).versions?.cocos || 'Unknown'
            };

            // Note: 'query-info' API doesn't exist, using 'query-config' instead
            Editor.Message.request('project', 'query-config', 'project').then((additionalInfo: any) => {
                if (additionalInfo) {
                    Object.assign(info, { config: additionalInfo });
                }
                resolve({ success: true, data: info });
            }).catch(() => {
                // Return basic info even if detailed query fails
                resolve({ success: true, data: info });
            });
        });
    }

    private async getProjectSettings(category: string = 'general'): Promise<ToolResponse> {
        return new Promise((resolve) => {
            // 使用正确的 project API 查询项目配置
            const configMap: Record<string, string> = {
                general: 'project',
                physics: 'physics',
                render: 'render',
                assets: 'asset-db'
            };

            const configName = configMap[category] || 'project';

            Editor.Message.request('project', 'query-config', configName).then((settings: any) => {
                resolve({
                    success: true,
                    data: {
                        category: category,
                        config: settings,
                        message: `${category} settings retrieved successfully`
                    }
                });
            }).catch((err: Error) => {
                resolve({ success: false, error: err.message });
            });
        });
    }

    private async refreshAssets(folder?: string): Promise<ToolResponse> {
        try {
            const targetPath = folder || 'db://assets';
            if (typeof (Editor as any).assetdb?.refresh === 'function') {
                (Editor as any).assetdb.refresh(targetPath);
            }
            return { success: true, message: `Assets refresh triggered for: ${targetPath}` };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    }

    private async importAsset(sourcePath: string, targetFolder: string): Promise<ToolResponse> {
        try {
            if (!fs.existsSync(sourcePath)) {
                return { success: false, error: 'Source file not found' };
            }
            const fileName = path.basename(sourcePath);
            const targetPath = targetFolder.startsWith('db://') ?
                targetFolder : `db://assets/${targetFolder}`;
            const result = await AssetDB.importAsset(sourcePath, `${targetPath}/${fileName}`);
            return { success: true, data: { uuid: result.uuid, path: result.url, message: `Asset imported: ${fileName}` } };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    }

    private async getAssetInfo(assetPath: string): Promise<ToolResponse> {
        try {
            const assetInfo = await AssetDB.queryAssetInfo(assetPath);
            const info: AssetInfo = {
                name: assetInfo.name,
                uuid: assetInfo.uuid,
                path: assetInfo.url,
                type: assetInfo.type,
                size: assetInfo.size,
                isDirectory: assetInfo.isDirectory
            };
            if (assetInfo.meta) {
                info.meta = { ver: assetInfo.meta.ver, importer: assetInfo.meta.importer };
            }
            return { success: true, data: info };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    }

    private async getAssets(type: string = 'all', folder: string = 'db://assets'): Promise<ToolResponse> {
        try {
            let pattern = `${folder}/**/*`;
            
            if (type !== 'all') {
                const typeExtensions: Record<string, string> = {
                    'scene': '*.scene',
                    'prefab': '*.prefab',
                    'script': '*.{ts,js}',
                    'texture': '*.{png,jpg,jpeg,gif,tga,bmp,psd}',
                    'material': '*.mtl',
                    'mesh': '*.{fbx,obj,dae}',
                    'audio': '*.{mp3,ogg,wav,m4a}',
                    'animation': '*.{anim,clip}'
                };
                const extension = typeExtensions[type];
                if (extension) pattern = `${folder}/**/${extension}`;
            }

            const results = await AssetDB.queryAssets(pattern);
            const assets = results.map(asset => ({
                name: asset.name, uuid: asset.uuid, path: asset.url,
                type: asset.type, size: asset.size, isDirectory: asset.isDirectory
            }));

            return { success: true, data: { type, folder, count: assets.length, assets } };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    }

    private async getBuildSettings(): Promise<ToolResponse> {
        return new Promise((resolve) => {
            // 检查构建器是否准备就绪
            Editor.Message.request('builder', 'query-worker-ready').then((ready: boolean) => {
                resolve({
                    success: true,
                    data: {
                        builderReady: ready,
                        message: 'This tool reports worker readiness only',
                        availableActions: [
                            'Open build panel with open_build_panel',
                            'Check builder status with check_builder_status',
                            'Start preview server with start_preview_server',
                            'Stop preview server with stop_preview_server',
                            'Export Android project with export_android_project',
                            'Export other platforms with export_platform_project',
                            'Query export tasks with get_android_build_status or get_platform_build_status'
                        ],
                        limitation: 'This tool does not report build task status'
                    }
                });
            }).catch((err: Error) => {
                resolve({ success: false, error: err.message });
            });
        });
    }

    private async openBuildPanel(): Promise<ToolResponse> {
        return new Promise((resolve) => {
            Editor.Message.request('builder', 'open').then(() => {
                resolve({
                    success: true,
                    message: 'Build panel opened successfully'
                });
            }).catch((err: Error) => {
                resolve({ success: false, error: err.message });
            });
        });
    }

    private async checkBuilderStatus(): Promise<ToolResponse> {
        return new Promise((resolve) => {
            Editor.Message.request('builder', 'query-worker-ready').then((ready: boolean) => {
                resolve({
                    success: true,
                    data: {
                        ready: ready,
                        status: ready ? 'Builder worker is ready' : 'Builder worker is not ready',
                        message: 'Builder status checked successfully'
                    }
                });
            }).catch((err: Error) => {
                resolve({ success: false, error: err.message });
            });
        });
    }

    private async startPreviewServer(port: number = 7456): Promise<ToolResponse> {
        return new Promise((resolve) => {
            resolve({
                success: false,
                error: 'Preview server control is not supported through MCP API',
                instruction: 'Please start the preview server manually using the editor menu: Project > Preview, or use the preview panel in the editor'
            });
        });
    }

    private async stopPreviewServer(): Promise<ToolResponse> {
        return new Promise((resolve) => {
            resolve({
                success: false,
                error: 'Preview server control is not supported through MCP API',
                instruction: 'Please stop the preview server manually using the preview panel in the editor'
            });
        });
    }

    private async createAsset(url: string, content: string | null = null, overwrite: boolean = false): Promise<ToolResponse> {
        try {
            const result = await AssetDB.createAsset(url, content, { overwrite });
            return { success: true, data: { uuid: result.uuid, url: result.url, message: content === null ? 'Folder created' : 'File created' } };
        } catch (err: any) { return { success: false, error: err.message }; }
    }

    private async queryAssetUuid(url: string): Promise<ToolResponse> {
        try {
            const uuid = await AssetDB.queryUuid(url);
            if (uuid) return { success: true, data: { url, uuid, message: 'OK' } };
            return { success: false, error: 'Asset UUID not found' };
        } catch (err: any) { return { success: false, error: err.message }; }
    }

    private async queryAssetUrl(uuid: string): Promise<ToolResponse> {
        try {
            const url = await AssetDB.queryUrl(uuid);
            if (url) return { success: true, data: { uuid, url, message: 'OK' } };
            return { success: false, error: 'Asset URL not found' };
        } catch (err: any) { return { success: false, error: err.message }; }
    }
    private async queryAssetPath(url: string): Promise<ToolResponse> {
        try {
            const fsp = AssetDB.dbUrlToFsPath(url); if (!fs.existsSync(fsp)) return { success: false, error: 'Not found' };
            return { success: true, data: { url, path: fsp } };
        } catch (err: any) { return { success: false, error: err.message }; }
    }
    private async copyAsset(source: string, target: string, overwrite = false): Promise<ToolResponse> {
        try { const r = await AssetDB.copyAsset(source, target, overwrite); return { success: true, data: { uuid: r.uuid, url: r.url } }; }
        catch (err: any) { return { success: false, error: err.message }; }
    }
    private async moveAsset(source: string, target: string, overwrite = false): Promise<ToolResponse> {
        try { const r = await AssetDB.moveAsset(source, target, overwrite); return { success: true, data: { uuid: r.uuid, url: r.url } }; }
        catch (err: any) { return { success: false, error: err.message }; }
    }
    private async deleteAsset(url: string): Promise<ToolResponse> {
        try { await AssetDB.deleteAsset(url); return { success: true, data: { url, message: 'Deleted' } }; }
        catch (err: any) { return { success: false, error: err.message }; }
    }
    private async saveAsset(url: string, content: string): Promise<ToolResponse> {
        try { await AssetDB.saveAsset(url, content); return { success: true, data: { url, message: 'Saved' } }; }
        catch (err: any) { return { success: false, error: err.message }; }
    }
    private async reimportAsset(url: string): Promise<ToolResponse> {
        try { await AssetDB.reimportAsset(url); return { success: true, data: { url, message: 'Reimported' } }; }
        catch (err: any) { return { success: false, error: err.message }; }
    }

    private async findAssetByName(args: any): Promise<ToolResponse> {
        const { name, exactMatch = false, assetType = 'all', folder = 'db://assets', maxResults = 20 } = args;
        
        return new Promise(async (resolve) => {
            try {
                // Get all assets in the specified folder
                const allAssetsResponse = await this.getAssets(assetType, folder);
                if (!allAssetsResponse.success || !allAssetsResponse.data) {
                    resolve({
                        success: false,
                        error: `Failed to get assets: ${allAssetsResponse.error}`
                    });
                    return;
                }
                
                const allAssets = allAssetsResponse.data.assets as any[];
                let matchedAssets: any[] = [];
                
                // Search for matching assets
                for (const asset of allAssets) {
                    const assetName = asset.name;
                    let matches = false;
                    
                    if (exactMatch) {
                        matches = assetName === name;
                    } else {
                        matches = assetName.toLowerCase().includes(name.toLowerCase());
                    }
                    
                    if (matches) {
                        // Get detailed asset info if needed
                        try {
                            const detailResponse = await this.getAssetInfo(asset.path);
                            if (detailResponse.success) {
                                matchedAssets.push({
                                    ...asset,
                                    details: detailResponse.data
                                });
                            } else {
                                matchedAssets.push(asset);
                            }
                        } catch {
                            matchedAssets.push(asset);
                        }
                        
                        if (matchedAssets.length >= maxResults) {
                            break;
                        }
                    }
                }
                
                resolve({
                    success: true,
                    data: {
                        searchTerm: name,
                        exactMatch,
                        assetType,
                        folder,
                        totalFound: matchedAssets.length,
                        maxResults,
                        assets: matchedAssets,
                        message: `Found ${matchedAssets.length} assets matching '${name}'`
                    }
                });
                
            } catch (error: any) {
                resolve({
                    success: false,
                    error: `Asset search failed: ${error.message}`
                });
            }
        });
    }
    
    /** 将 AssetDB 记录的子资源关联到已知资源，使用实际身份和 URL。 */
    private async getAssetDetails(assetPath: string, includeSubAssets: boolean = true): Promise<ToolResponse> {
        try {
            const result = await this.getAssetInfo(assetPath);
            if (!result.success) return result;
            const asset = result.data as AssetInfo;
            const subAssets = includeSubAssets && !asset.isDirectory ? await this.readSubAssets(asset.uuid || assetPath) : [];
            return { success: true, data: { assetPath, includeSubAssets, ...asset, subAssets, message: `Asset details retrieved. Found ${subAssets.length} sub-assets.` } };
        } catch (error) {
            return { success: false, error: `读取资源详情失败：${error instanceof Error ? error.message : String(error)}` };
        }
    }

    /** 子资源尚未登记 URL 时保留其原生 UUID 和导入状态。 */
    private async readSubAssets(urlOrUuid: string) {
        const meta = await AssetDB.queryAssetMeta(urlOrUuid);
        const parentUuid = typeof meta.uuid === 'string' ? meta.uuid : urlOrUuid;
        const entries = meta.subMetas;
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return [];
        return Promise.all(Object.entries(entries).map(async ([id, child]) => {
            if (!child || typeof child.uuid !== 'string' || !child.uuid) {
                throw new Error(`AssetDB 子资源缺少 UUID：${id}`);
            }
            const assetUrl = child.imported === false ? null : await Editor.Message.request('asset-db', 'query-url', child.uuid);
            return {
                id,
                uuid: child.uuid,
                type: child.importer === 'sprite-frame' ? 'spriteFrame' : child.importer,
                importer: child.importer,
                imported: child.imported,
                ...(assetUrl ? { url: assetUrl } : {}),
                ...(child.uuid.startsWith(`${parentUuid}@`) ? { suffix: child.uuid.slice(parentUuid.length) } : {}),
            };
        }));
    }
}
