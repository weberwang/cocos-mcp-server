/** MCP 按钮点击事件输入，UUID 属于当前编辑场景或独立预制体。 */
export interface ButtonClickOptions {
    nodeUuid: string;
    targetNodeUuid: string;
    componentType: string;
    handler: string;
    customEventData?: string;
    index?: number;
}

/** 点击事件写入结果，包含原生类 ID，便于调用者核对实际绑定。 */
export type ButtonClickResult = { success: false; error: string } | { success: true; data: {
    nodeUuid: string; targetNodeUuid: string; componentType: string; componentId: string;
    handler: string; customEventData: string; index: number; changed: boolean;
} };

/** 在当前编辑树中查找节点，Creator 的 getChildByUuid 只查直接子项。 */
function findEditedNode(root: any, uuid: string): any {
    const pending = [root];
    while (pending.length) {
        const node = pending.pop();
        if (node.uuid === uuid) return node;
        pending.push(...node.children);
    }
    return null;
}

/** 只允许真实组件声明的方法，跳过引擎基类方法与访问器。 */
function hasComponentMethod(component: object, name: string, basePrototype: object): boolean {
    for (let prototype = component; prototype && prototype !== basePrototype && prototype !== Object.prototype;
        prototype = Object.getPrototypeOf(prototype)) {
        const property = Object.getOwnPropertyDescriptor(prototype, name);
        if (property) return name !== 'constructor' && typeof property.value === 'function';
    }
    return false;
}

/** 获取场景进程真实节点和组件，并写入可由 Creator 序列化的 cc.ClickEvent。 */
export function bindButtonClickEvent(options: ButtonClickOptions, apply: boolean, cc = require('cc')): ButtonClickResult {
    /** 返回场景脚本可经由 IPC 传输的验证错误。 */
    const fail = (error: string): ButtonClickResult => ({ success: false, error });
    const { nodeUuid, targetNodeUuid, componentType, handler, customEventData = '', index } = options;
    if (![nodeUuid, targetNodeUuid, componentType, handler].every(value => typeof value === 'string' && value.trim())) {
        return fail('必须提供按钮、目标节点、组件和方法');
    }
    if (typeof customEventData !== 'string' || (index !== undefined && (!Number.isSafeInteger(index) || index < 0))) {
        return fail('customEventData 必须是字符串，index 必须是非负整数');
    }
    const scene = cc.director.getScene();
    if (!scene) return fail('当前没有可编辑的场景');
    const node = findEditedNode(scene, nodeUuid.trim());
    const target = findEditedNode(scene, targetNodeUuid.trim());
    if (!node || !target) return fail('按钮和目标节点必须属于当前编辑场景');
    const button = node.getComponent(cc.Button);
    if (!button) return fail('指定节点没有 cc.Button');

    const requestedType = componentType.trim();
    const components = target.getComponents(cc.Component).filter((component: object) =>
        cc.js.getClassName(component) === requestedType || cc.js._getClassId(component) === requestedType);
    if (components.length !== 1) return fail('目标节点上必须有唯一匹配的组件');
    const component = components[0];
    const name = handler.trim();
    if (!hasComponentMethod(component, name, cc.Component.prototype)) return fail('目标组件没有此可绑定的方法');
    const componentId = cc.js._getClassId(component);
    if (!componentId) return fail('目标组件没有已注册的类 ID');
    const className = cc.js.getClassName(component);
    const events = button.clickEvents;
    if (index !== undefined && index >= events.length) return fail('点击事件 index 超出现有事件范围');

    /** 判断已有事件能否复用，保留同一原生组件的旧式类名引用。 */
    const matches = (event: any): boolean => event?.target === target && event.handler === name
        && event.customEventData === customEventData
        && (event._componentId === componentId || (!event._componentId && event.component === className));
    // 相同的重复请求复用现有槽位，显式索引只检查并改写该槽位。
    const currentIndex = index ?? events.findIndex(matches);
    const changed = currentIndex < 0 || !matches(events[currentIndex]);
    const slot = currentIndex < 0 ? events.length : currentIndex;
    if (changed && apply === true) {
        const event = new cc.Component.EventHandler();
        event.target = target;
        event.component = className;
        event._componentId = componentId;
        event.handler = name;
        event.customEventData = customEventData;
        const next = [...events];
        next[slot] = event;
        button.clickEvents = next;
    }
    return { success: true, data: {
        nodeUuid: node.uuid, targetNodeUuid: target.uuid, componentType: className, componentId,
        handler: name, customEventData, index: slot, changed,
    } };
}
