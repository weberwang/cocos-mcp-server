/** Creator 多场景管理器中用于定位和保存当前预制体的接口。 */
export interface PrefabSceneManager {
    readonly useMultipleEdit: boolean;
    readonly curFocus: string;
    getStashScene(uuid: string): { uuid: string; loaded: boolean } | undefined;
    saveScene(uuid: string): Promise<boolean>;
}

/** Creator 当前场景编辑模式提供的原生保存接口。 */
export interface PrefabEditingFacade {
    queryMode(): string;
    queryCurrentSceneUuid(): string;
    querySceneDirty(): Promise<boolean>;
    saveScene(asNew: false): Promise<boolean | string | undefined>;
}

/** 持有当前模式实例的 Creator 原生管理器。 */
export interface PrefabFacadeManager {
    getCurrentFacade(): PrefabEditingFacade;
}

/** 在场景进程里核对当前编辑目标，并把具体资源 UUID 交给原生保存。 */
export async function saveFocusedPrefab(
    uuid: string, manager: PrefabSceneManager, facadeManager: PrefabFacadeManager,
): Promise<boolean> {
    if (!manager.useMultipleEdit) {
        const prefab = facadeManager.getCurrentFacade();
        /** 异步查询后再次校验，保存调用与最终校验之间不让出场景进程。 */
        const isCurrent = () => prefab.queryMode() === 'prefab' && prefab.queryCurrentSceneUuid() === uuid
            && facadeManager.getCurrentFacade() === prefab;
        if (!isCurrent()) return false;
        const dirty = await prefab.querySceneDirty();
        if (!isCurrent()) return false;
        if (dirty === false) return true;
        const saved = await prefab.saveScene(false);
        return saved === true || saved === uuid || (saved === undefined && dirty === true && isCurrent()
            && await prefab.querySceneDirty() === false);
    }
    const current = manager.getStashScene(uuid);
    if (manager.curFocus !== uuid || current?.uuid !== uuid || !current.loaded) {
        return false;
    }
    return manager.saveScene(uuid);
}
