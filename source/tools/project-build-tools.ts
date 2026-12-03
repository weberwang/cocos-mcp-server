import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { ToolDefinition, ToolResponse } from '../types';
import { BUILD_PLATFORMS, BUILD_TOOL_NAMES, BuildPlatform, EXPORT_PLATFORMS } from './build-platforms';

/** 构建请求仅包含允许调用者调整的参数。 */
interface BuildRequest {
    requestId: string;
    startScene: string;
    outputName: string;
    debug: boolean;
    identifier?: string;
}
/** 注入编辑器消息和工程路径，使安全边界可独立测试。 */
export interface ProjectBuildDeps {
    projectPath: () => string;
    request: (pkg: string, message: string, ...args: any[]) => Promise<any>;
    hostPlatform?: NodeJS.Platform;
}

let submissionInProgress = false;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SAFE_OUTPUT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** 把预期的输入错误与可能携带敏感数据的编辑器异常区分开。 */
class BuildInputError extends Error {}

/** 对文件路径逐级检查链接，避免使用者把构建输出引向工程外。 */
function assertNoLinks(project: string, relative: string): string {
    const root = path.resolve(project);
    let cursor = root;
    if (fs.lstatSync(cursor).isSymbolicLink()) throw new BuildInputError('工程目录不能是符号链接');
    for (const part of relative.split('/')) {
        cursor = path.join(cursor, part);
        try {
            if (fs.lstatSync(cursor).isSymbolicLink()) throw new BuildInputError('构建目录包含符号链接');
        } catch (error: any) {
            if (error.code !== 'ENOENT') throw error;
        }
    }
    return cursor;
}

/** 只允许当前平台声明的参数，禁止传入 Creator 的任意构建配置。 */
function parseRequest(platform: BuildPlatform, args: any): BuildRequest {
    const identifierKey = BUILD_PLATFORMS[platform].identifier;
    const allowed = new Set(['requestId', 'startScene', 'outputName', 'debug']);
    if (platform !== 'android') allowed.add('platform');
    if (identifierKey) allowed.add(identifierKey);
    if (!args || typeof args !== 'object' || Object.keys(args).some(key => !allowed.has(key))) throw new BuildInputError('存在不支持的构建参数');
    const { requestId, startScene } = args;
    if (typeof requestId !== 'string' || !SAFE_NAME.test(requestId) || RESERVED.test(requestId)) throw new BuildInputError('requestId 格式无效');
    const outputName = args.outputName === undefined ? `${platform}-mcp-${requestId}` : args.outputName;
    if (typeof outputName !== 'string' || !SAFE_OUTPUT.test(outputName) || RESERVED.test(outputName)) throw new BuildInputError('outputName 格式无效');
    const identifier = identifierKey ? args[identifierKey] : undefined;
    if (identifierKey === 'packageName') {
        // Creator 要求 Apple Bundle Identifier 的最后一段以字母开头。
        const pattern = platform === 'android' ? /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/i : /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i;
        if (typeof identifier !== 'string' || identifier.length > 255 || !pattern.test(identifier)) throw new BuildInputError('包名格式无效');
    } else if (identifierKey === 'appId' && (typeof identifier !== 'string' || !SAFE_NAME.test(identifier))) {
        throw new BuildInputError('appId 格式无效');
    }
    if (typeof startScene !== 'string' || !UUID.test(startScene)) throw new BuildInputError('启动场景 UUID 格式无效');
    if (args.debug !== undefined && typeof args.debug !== 'boolean') throw new BuildInputError('debug 必须为布尔值');
    return { requestId, identifier, startScene: startScene.toLowerCase(), outputName, debug: args.debug === true };
}

/** 将平台加入任务身份，让同一个请求 ID 可以用于多个平台。 */
function taskIdFor(platform: BuildPlatform, requestId: string): string {
    const hex = createHash('sha256').update(`cocos-mcp-${platform}:${requestId}`).digest('hex').slice(0, 12);
    return String(parseInt(hex, 16) + 100000000000000);
}

/** 隐藏签名、密钥和密码等常见敏感配置，日志中不输出原始值。 */
function sanitize(text: string, options: any): string {
    const secrets: string[] = [];
    const visited = new Set<any>();
    /** 递归收集本任务中真实配置的敏感值，覆盖日志中的非键值格式。 */
    const collect = (value: any): void => {
        if (!value || typeof value !== 'object' || visited.has(value)) return;
        visited.add(value);
        for (const [key, item] of Object.entries(value)) {
            if (/(password|secret|token|api[_-]?key|sdk[_-]?key|xxtea[_-]?key|dev[_-]?key|keystorealias)/i.test(key) && typeof item === 'string' && item) {
                // 构建日志可能把同一值写成原文、JSON 转义或 JavaScript 单引号转义。
                const jsonValue = JSON.stringify(item).slice(1, -1);
                secrets.push(item, jsonValue, JSON.stringify(jsonValue).slice(1, -1), item.replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
            }
            else collect(item);
        }
    };
    collect(options);
    let result = text;
    for (const secret of secrets.sort((a, b) => b.length - a.length)) result = result.split(secret).join('[已隐藏]');
    // 无法识别的敏感值按整行隐藏；跨行值仍由上面的真实配置值处理。
    return result.split('\n').map(line => /(?:password|secret|token|api[_-]?key|sdk[_-]?key|xxtea[_-]?key|dev[_-]?key|keystorealias)[\w.-]*["']?\s*[:=]/i.test(line) ? '[敏感配置行已隐藏]' : line).join('\n');
}

/** 生成调用者可以控制的平台字段，其他选项由 Creator 补齐。 */
function platformOptions(platform: BuildPlatform, identifier?: string): Record<string, unknown> {
    if (platform === 'android') {
        return { packageName: identifier, orientation: { portrait: true, upsideDown: false, landscapeLeft: false, landscapeRight: false } };
    }
    const key = creatorIdentifierKey(platform);
    return key ? { [key]: identifier } : {};
}

/** 小游戏使用 Creator 的小写字段，MCP 参数使用 appId。 */
function creatorIdentifierKey(platform: BuildPlatform): 'appid' | 'packageName' | undefined {
    const key = BUILD_PLATFORMS[platform].identifier;
    return key === 'appId' ? 'appid' : key;
}

/** 通过 Creator 构建队列提交工程导出，并提供状态和有限日志查询。 */
export class ProjectBuildTools {
    /** 默认由 Creator 注入运行环境，测试用替身避免启动编辑器。 */
    constructor(private readonly deps: ProjectBuildDeps = {
        projectPath: () => Editor.Project.path,
        request: (pkg, message, ...args) => (Editor.Message.request as any)(pkg, message, ...args),
    }) {}

    /** 提供可发现的 MCP 参数合同。 */
    getTools(): ToolDefinition[] {
        const id = { type: 'string', description: 'Stable ASCII request identifier', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$' };
        const platform = { type: 'string', enum: [...EXPORT_PLATFORMS] };
        const common = { requestId: id, startScene: { type: 'string' }, outputName: { type: 'string' }, debug: { type: 'boolean', default: false } };
        const packageName = { type: 'string', description: 'Bundle identifier required for iOS and macOS' };
        const tailLines = { type: 'integer', minimum: 1, maximum: 200, default: 80 };
        const n = BUILD_TOOL_NAMES;
        return [
            { name: n.androidExport, description: 'Queue an Android project export without compilation or device execution', inputSchema: { type: 'object', additionalProperties: false, properties: { ...common, packageName: { type: 'string' } }, required: ['requestId', 'packageName', 'startScene'] } },
            { name: n.androidStatus, description: 'Read the state and check the project output for an Android export', inputSchema: { type: 'object', additionalProperties: false, properties: { requestId: id }, required: ['requestId'] } },
            { name: n.androidLog, description: 'Read a bounded, redacted tail of an Android export log', inputSchema: { type: 'object', additionalProperties: false, properties: { requestId: id, tailLines }, required: ['requestId'] } },
            {
                name: n.export,
                description: 'Queue a Web, mini game, Windows, iOS or macOS project export. Android uses export_android_project.',
                inputSchema: {
                    type: 'object', additionalProperties: false,
                    properties: { ...common, platform, appId: { type: 'string', description: 'Required for WeChat and Douyin mini games' }, packageName },
                    required: ['platform', 'requestId', 'startScene'],
                },
            },
            { name: n.status, description: 'Read the state and check the project output for a platform export', inputSchema: { type: 'object', additionalProperties: false, properties: { requestId: id, platform }, required: ['platform', 'requestId'] } },
            { name: n.log, description: 'Read a bounded, redacted tail of a platform export log', inputSchema: { type: 'object', additionalProperties: false, properties: { requestId: id, platform, tailLines }, required: ['platform', 'requestId'] } },
        ];
    }

    /** 路由有限操作；编辑器异常使用固定错误避免泄露配置。 */
    async execute(name: string, args: any): Promise<ToolResponse> {
        try {
            const n = BUILD_TOOL_NAMES;
            switch (name) {
                case n.androidExport: return await this.submit('android', args);
                case n.androidStatus: return await this.status('android', args);
                case n.androidLog: return await this.log('android', args);
                case n.export: return await this.submit(this.parsePlatform(args), args);
                case n.status: return await this.status(this.parsePlatform(args), args);
                case n.log: return await this.log(this.parsePlatform(args), args);
                default: throw new BuildInputError('未知构建操作');
            }
        } catch (error: any) {
            return { success: false, error: error instanceof BuildInputError ? error.message : '编辑器构建操作失败，请检查 Creator 构建日志' };
        }
    }

    /** 通用入口只能使用显式支持的平台，避免绕过 Android 工具开关。 */
    private parsePlatform(args: any): typeof EXPORT_PLATFORMS[number] {
        const platform = args?.platform;
        if (!EXPORT_PLATFORMS.includes(platform)) throw new BuildInputError('不支持的导出平台');
        return platform;
    }

    /** 校验查询参数并推导只能由本工具创建的任务身份。 */
    private requestId(platform: BuildPlatform, args: any, keys: string[]): string {
        if (platform !== 'android') keys = [...keys, 'platform'];
        if (!args || typeof args !== 'object' || Object.keys(args).some(key => !keys.includes(key)) || typeof args.requestId !== 'string' || !SAFE_NAME.test(args.requestId) || RESERVED.test(args.requestId)) throw new BuildInputError('请求参数无效');
        return args.requestId;
    }

    /** 日志路径与请求身份绑定，客户端不能提供文件路径。 */
    private paths(platform: BuildPlatform, requestId: string, outputName: string): { output: string; project: string; log: string } {
        const root = this.deps.projectPath();
        const output = assertNoLinks(root, `build/${outputName}`);
        const project = BUILD_PLATFORMS[platform].nativeProject ? assertNoLinks(root, `build/${outputName}/proj`) : output;
        const log = assertNoLinks(root, `temp/builder/mcp-${platform}/${requestId}.log`);
        return { output, project, log };
    }

    /** 只接受带本工具固定标记和日志路径的队列任务。 */
    private owned(task: any, platform: BuildPlatform, requestId: string): boolean {
        if (!task || task.id !== taskIdFor(platform, requestId) || task.options?.taskName !== `mcp-${platform}-${requestId}` || task.options?.platform !== platform || task.options?.buildPath !== 'project://build') return false;
        const output = task.options.outputName;
        if (typeof output !== 'string' || !SAFE_OUTPUT.test(output) || RESERVED.test(output)) return false;
        const expected = this.paths(platform, requestId, output).log;
        return typeof task.options.logDest === 'string' && path.resolve(task.options.logDest) === path.resolve(expected);
    }

    /** 将 Creator 原始任务映射为不含构建密钥的最小状态。 */
    private projectTask(task: any, platform: BuildPlatform, requestId: string): any {
        const spec = BUILD_PLATFORMS[platform];
        const paths = this.paths(platform, requestId, task.options.outputName);
        // 标志文件只代表预期的构建输出存在，不执行编译或部署验证。
        const isRegularFile = (file: string): boolean => {
            try { return fs.lstatSync(file).isFile(); } catch (error: any) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error; }
        };
        const artifactVerified = task.state === 'success' && spec.markers.every(marker => isRegularFile(path.join(paths.project, marker)));
        const key = creatorIdentifierKey(platform);
        return {
            requestId, taskId: task.id, state: task.state, progress: task.progress, stage: task.stage,
            message: sanitize(String(task.message || ''), task.options), outputPath: paths.output, projectPath: paths.project,
            logPath: paths.log, artifactVerified, startScene: task.options.startScene, debug: task.options.debug === true,
            ...(platform !== 'android' && { platform }),
            ...(spec.identifier && key && { [spec.identifier]: task.options.packages?.[platform]?.[key] }),
        };
    }

    /** Creator 已注册对应扩展后才允许新增的导出平台入队。 */
    private async assertRegistered(platform: BuildPlatform): Promise<void> {
        if (platform === 'android') return;
        const result = await this.deps.request('builder', 'query-platform-config');
        if (!result?.config || !Object.prototype.hasOwnProperty.call(result.config, platform) || !result.config[platform]) {
            throw new BuildInputError(`当前 Creator 未注册 ${platform} 构建平台`);
        }
    }

    /** 提交前校验场景、输出目录和构建队列，锁在第一次异步操作之前获取。 */
    private async submit(platform: BuildPlatform, args: any): Promise<ToolResponse> {
        const input = parseRequest(platform, args);
        const host = BUILD_PLATFORMS[platform].host;
        if (host && host !== (this.deps.hostPlatform ?? process.platform)) {
            throw new BuildInputError(`${platform} 导出需要在 ${host === 'darwin' ? 'macOS' : 'Windows'} 上运行 Creator`);
        }
        if (submissionInProgress) throw new BuildInputError('已有导出请求正在提交');
        submissionInProgress = true;
        try {
            const id = taskIdFor(platform, input.requestId);
            const key = creatorIdentifierKey(platform);
            const previous = await this.deps.request('builder', 'query-task', id);
            if (previous) {
                if (!this.owned(previous, platform, input.requestId)) throw new BuildInputError('请求 ID 与其他构建任务冲突');
                const options = previous.options;
                if (options.outputName !== input.outputName || (key && options.packages?.[platform]?.[key] !== input.identifier) || String(options.startScene).toLowerCase() !== input.startScene || (options.debug === true) !== input.debug) throw new BuildInputError('请求 ID 已用于不同的构建参数');
                return { success: true, data: { ...this.projectTask(previous, platform, input.requestId), reused: true } };
            }
            if (!await this.deps.request('builder', 'query-worker-ready') || !await this.deps.request('asset-db', 'query-ready')) throw new BuildInputError('构建服务或资源数据库尚未就绪');
            await this.assertRegistered(platform);
            const queue = await this.deps.request('builder', 'query-tasks-info');
            if (!Array.isArray(queue?.list)) throw new BuildInputError('无法读取构建任务队列');
            if (queue.list.some((task: any) => ['waiting', 'processing'].includes(task.state))) throw new BuildInputError('已有构建任务正在执行或等待');
            const asset = await this.deps.request('asset-db', 'query-asset-info', input.startScene);
            if (!asset || asset.imported !== true || asset.invalid === true || asset.type !== 'cc.SceneAsset' || typeof asset.url !== 'string' || !asset.url.startsWith('db://assets/') || !asset.url.endsWith('.scene') || String(asset.uuid).toLowerCase() !== input.startScene) throw new BuildInputError('启动场景未在 AssetDB 中就绪');
            const paths = this.paths(platform, input.requestId, input.outputName);
            if (fs.existsSync(paths.output)) throw new BuildInputError('输出目录已存在，拒绝覆盖');
            if (fs.existsSync(paths.log)) throw new BuildInputError('该请求的日志已存在，拒绝覆盖');
            fs.mkdirSync(path.dirname(paths.log), { recursive: true });
            this.paths(platform, input.requestId, input.outputName);
            const selectedOptions = platformOptions(platform, input.identifier);
            const options = {
                platform, buildPath: 'project://build', outputName: input.outputName, taskName: `mcp-${platform}-${input.requestId}`,
                taskId: id, logDest: paths.log, startScene: input.startScene, debug: input.debug,
                sourceMaps: false, packAutoAtlas: false, useSplashScreen: false, packages: { [platform]: selectedOptions },
                buildStageGroup: {}, nextStages: [],
            };
            const completed = await this.deps.request('builder', 'check-and-complete-options', options);
            if (!completed?.packages?.[platform]) throw new BuildInputError('构建参数校验未通过');
            // 校验完成后再次固定范围，避免平台默认值带入后续编译或运行阶段。
            Object.assign(completed, options, { packages: completed.packages, buildStageGroup: {}, nextStages: [] });
            Object.assign(completed.packages[platform], selectedOptions);
            if (!Array.isArray(completed.scenes)) throw new BuildInputError('构建场景列表不可用');
            if (!completed.scenes.some((scene: any) => String(scene.uuid).toLowerCase() === input.startScene)) completed.scenes.push({ url: asset.url, uuid: input.startScene });
            const checkedPaths = this.paths(platform, input.requestId, input.outputName);
            if (fs.existsSync(checkedPaths.output)) throw new BuildInputError('输出目录已存在，拒绝覆盖');
            if (fs.existsSync(checkedPaths.log)) throw new BuildInputError('该请求的日志已存在，拒绝覆盖');
            const accepted = await this.deps.request('builder', 'add-task', completed, false);
            if (accepted !== 1) throw new BuildInputError('Creator 未接受构建任务');
            const task = await this.deps.request('builder', 'query-task', id);
            if (!this.owned(task, platform, input.requestId)) throw new BuildInputError('构建已提交但无法确认任务，请先检查 Creator 构建队列');
            return { success: true, data: { ...this.projectTask(task, platform, input.requestId), reused: false } };
        } finally { submissionInProgress = false; }
    }

    /** 读取实际队列状态，只有构建成功且该平台标志文件齐全才确认产物。 */
    private async status(platform: BuildPlatform, args: any): Promise<ToolResponse> {
        const requestId = this.requestId(platform, args, ['requestId']);
        const task = await this.deps.request('builder', 'query-task', taskIdFor(platform, requestId));
        if (!this.owned(task, platform, requestId)) throw new BuildInputError('未找到该导出任务');
        return { success: true, data: this.projectTask(task, platform, requestId) };
    }

    /** 只读取任务专属日志尾部，并限制字节数与行数。 */
    private async log(platform: BuildPlatform, args: any): Promise<ToolResponse> {
        const requestId = this.requestId(platform, args, ['requestId', 'tailLines']);
        const count = args.tailLines === undefined ? 80 : args.tailLines;
        if (!Number.isInteger(count) || count < 1 || count > 200) throw new BuildInputError('日志行数必须在 1 到 200 之间');
        const task = await this.deps.request('builder', 'query-task', taskIdFor(platform, requestId));
        if (!this.owned(task, platform, requestId)) throw new BuildInputError('未找到该导出任务');
        const logPath = this.paths(platform, requestId, task.options.outputName).log;
        const identity = { requestId, logPath, ...(platform !== 'android' && { platform }) };
        if (!fs.existsSync(logPath)) return { success: true, data: { ...identity, available: false, text: '' } };
        if (!fs.statSync(logPath).isFile()) throw new BuildInputError('日志路径不是文件');
        const fd = fs.openSync(logPath, 'r');
        try {
            const size = fs.fstatSync(fd).size;
            const length = Math.min(size, 65536);
            const bytes = Buffer.alloc(length);
            fs.readSync(fd, bytes, 0, length, size - length);
            const lines = bytes.toString('utf8').split(/\r?\n/);
            // 日志从中间截断时丢弃首个不完整行，避免输出截断的敏感配置片段。
            if (size > length) lines.shift();
            const text = sanitize(lines.slice(-count).join('\n'), task.options);
            return { success: true, data: { ...identity, available: true, truncated: size > length, text } };
        } finally { fs.closeSync(fd); }
    }
}
