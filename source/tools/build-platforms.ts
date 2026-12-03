/** 导出目标与 Creator 3.8.8 对应的平台包名一致。 */
export const EXPORT_PLATFORMS = ['web-mobile', 'web-desktop', 'wechatgame', 'bytedance-mini-game', 'windows', 'ios', 'mac'] as const;

/** Android 保留独立工具入口，底层与其他平台共用构建队列。 */
export type BuildPlatform = 'android' | typeof EXPORT_PLATFORMS[number];

/** 平台的宿主限制、专属参数及输出检查规则。 */
interface BuildPlatformSpec {
    readonly host?: NodeJS.Platform;
    readonly identifier?: 'packageName' | 'appId';
    readonly nativeProject?: true;
    readonly markers: readonly string[];
}

/** 原生平台仅检查工程配置文件；Web 和小游戏检查各自入口文件。 */
export const BUILD_PLATFORMS: Record<BuildPlatform, BuildPlatformSpec> = {
    android: { identifier: 'packageName', nativeProject: true, markers: ['build.gradle', 'settings.gradle'] },
    'web-mobile': { markers: ['index.html'] },
    'web-desktop': { markers: ['index.html'] },
    wechatgame: { identifier: 'appId', markers: ['game.js', 'game.json', 'project.config.json'] },
    'bytedance-mini-game': { identifier: 'appId', markers: ['game.js', 'game.json', 'project.config.json'] },
    windows: { host: 'win32', nativeProject: true, markers: ['cfg.cmake'] },
    ios: { host: 'darwin', identifier: 'packageName', nativeProject: true, markers: ['cfg.cmake'] },
    mac: { host: 'darwin', identifier: 'packageName', nativeProject: true, markers: ['cfg.cmake'] },
};

/** 项目工具、配置迁移与 MCP 分发共用名称，避免新增入口漏掉开关控制。 */
export const BUILD_TOOL_NAMES = {
    androidExport: 'export_android_project',
    androidStatus: 'get_android_build_status',
    androidLog: 'get_android_build_log',
    export: 'export_platform_project',
    status: 'get_platform_build_status',
    log: 'get_platform_build_log',
} as const;
