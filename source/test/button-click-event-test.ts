import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindButtonClickEvent } from '../button-click-event';
import { ButtonClickTools } from '../tools/button-click-tools';

/** 提供带两层子节点的场景，使用真实对象引用模拟 Creator 原生事件。 */
function makeFixture() {
    /** 模拟引擎组件基类和原生事件构造器。 */
    class Component {
        static EventHandler = class {
            target: unknown;
            _componentId = '';
            handler = '';
        };
    }
    /** 模拟项目脚本公开的方法。 */
    class ModalScript extends Component {
        onContinue(): void { throw new Error('绑定阶段不应调用脚本方法'); }
        onRetry(): void { throw new Error('绑定阶段不应调用脚本方法'); }
    }
    /** 模拟已有按钮的点击事件列表。 */
    class Button extends Component { clickEvents: any[] = []; }
    const button = new Button();
    const target = { uuid: 'target', children: [], getComponents: () => [new ModalScript()] };
    const child = { uuid: 'button', children: [], getComponent: () => button };
    const scene = { uuid: 'scene', children: [{ uuid: 'root', children: [target, child] }] };
    const cc = { Component, Button, director: { getScene: () => scene }, js: {
        getClassName: () => 'ModalScript', _getClassId: () => 'script-id',
    } };
    const options = { nodeUuid: 'button', targetNodeUuid: 'target', componentType: 'ModalScript', handler: 'onContinue' };
    return { button, target, cc, options };
}

test('验证、写入、重复请求和按索引替换按钮事件', () => {
    const { cc, button, options, target } = makeFixture();
    assert.equal(bindButtonClickEvent(options, false, cc).success, true);
    assert.equal(button.clickEvents.length, 0);
    assert.equal(bindButtonClickEvent(options, true, cc).success, true);
    const event = button.clickEvents[0];
    assert.ok(event instanceof cc.Component.EventHandler);
    assert.equal(event.target, target);
    assert.equal(event._componentId, 'script-id');
    assert.equal(event.handler, 'onContinue');
    const repeated = bindButtonClickEvent({ ...options, componentType: 'script-id' }, true, cc);
    assert.ok(repeated.success && !repeated.data.changed);
    assert.equal(button.clickEvents.length, 1);
    assert.equal(bindButtonClickEvent({ ...options, handler: 'onRetry' }, true, cc).success, true);
    const unrelated = button.clickEvents[1];
    assert.equal(bindButtonClickEvent({ ...options, index: 0, customEventData: 'continue' }, true, cc).success, true);
    assert.equal(button.clickEvents[0].customEventData, 'continue');
    assert.equal(button.clickEvents[1], unrelated);
});

test('拒绝缺失节点、组件方法及越界索引', () => {
    const { cc, options, button } = makeFixture();
    for (const patch of [{ nodeUuid: 'absent' }, { targetNodeUuid: 'absent' }, { componentType: 'Wrong' },
        { handler: 'missing' }, { handler: 'constructor' }, { index: -1 }, { index: 0 }]) {
        assert.equal(bindButtonClickEvent({ ...options, ...patch }, true, cc).success, false);
    }
    assert.equal(button.clickEvents.length, 0);
});

test('MCP 先验证，再提交原生撤销记录，失败时取消记录', async () => {
    const { cc, options, button } = makeFixture();
    const original = (globalThis as any).Editor;
    const calls: string[] = [];
    let failApply = false;
    let failRecord = false;
    (globalThis as any).Editor = { Message: { request: async (channel: string, method: string, argument: any) => {
        assert.equal(channel, 'scene');
        if (method === 'execute-scene-script') {
            const [input, apply] = argument.args;
            calls.push(apply ? 'apply' : 'validate');
            if (apply && failApply) throw new Error('编辑场景已切换');
            return bindButtonClickEvent(input, apply, cc);
        }
        calls.push(method);
        if (method === 'begin-recording') { assert.equal(argument, 'button'); return 'undo-id'; }
        assert.equal(argument, 'undo-id');
        if (method === 'end-recording') return !failRecord;
    } } };
    try {
        const tools = new ButtonClickTools();
        assert.equal((await tools.execute('bind_button_click', { ...options, handler: 'unknown' })).success, false);
        assert.deepEqual(calls.splice(0), ['validate']);
        assert.equal((await tools.execute('bind_button_click', options)).success, true);
        assert.deepEqual(calls.splice(0), ['validate', 'begin-recording', 'apply', 'end-recording']);
        failApply = true;
        assert.equal((await tools.execute('bind_button_click', { ...options, handler: 'onRetry' })).success, false);
        assert.deepEqual(calls.splice(0), ['validate', 'begin-recording', 'apply', 'cancel-recording']);
        assert.equal(button.clickEvents.length, 1);
        failApply = false;
        failRecord = true;
        const unrecorded = await tools.execute('bind_button_click', { ...options, handler: 'onRetry' });
        assert.equal(unrecorded.success, false);
        assert.match(unrecorded.error ?? '', /撤销记录/);
        assert.deepEqual(calls, ['validate', 'begin-recording', 'apply', 'end-recording']);
    } finally {
        (globalThis as any).Editor = original;
    }
});
