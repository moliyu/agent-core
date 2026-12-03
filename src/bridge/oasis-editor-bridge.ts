import { PageBridge } from "./page-bridge.js";
import type { DeclarativeTreeNode } from "./tree-compiler.js";

export const OASIS_UI_EDITOR_BRIDGE_KEY = "__OASIS_UI_EDITOR_BRIDGE__";

export interface OasisBridgeAvailability {
  available: boolean;
  readonly: boolean;
  componentCount: number;
  nodeCount: number;
}

export interface OasisBridgeNodeDetails {
  nodeId: string;
  type: string;
  displayName: string;
  name: string;
  props: Record<string, unknown>;
  parentId: string | null;
  childIds: string[];
  linkedNodes: Record<string, string>;
  linkedNodeIds: string[];
  isCanvas: boolean;
  hidden: boolean;
  metadata: unknown;
}

export interface OasisBridgeSnapshot {
  selectedNodeId: string | undefined;
  serializedNodes: Record<string, any>;
  metadata: Record<string, any>;
}

export interface OasisBridgeResult<T = any> {
  ok: boolean;
  data?: T;
  code?: string;
  message?: string;
  mutationState?: string;
}

/**
 * 针对 Oasis 前端编辑器 window.__OASIS_UI_EDITOR_BRIDGE__ 的强类型操作封装
 */
export class OasisEditorBridge {
  constructor(public readonly pageBridge: PageBridge) {}

  /**
   * 等待页面上的编辑器 Bridge 初始化就绪
   */
  public async waitForReady(timeoutMs = 15000): Promise<void> {
    await this.pageBridge.waitForFunction(
      `Boolean(window.${OASIS_UI_EDITOR_BRIDGE_KEY} && window.${OASIS_UI_EDITOR_BRIDGE_KEY}.getAvailability().ok)`,
      { timeoutMs }
    );
  }

  /**
   * 通用调用封装：自动校验返回值中的 ok: true / false
   */
  private async invokeBridgeMethod<T = any>(
    methodName: string,
    args: any[] = [],
    timeoutMs = 25000
  ): Promise<T> {
    const res = await this.pageBridge.callWindowMethod<OasisBridgeResult<T>>(
      `${OASIS_UI_EDITOR_BRIDGE_KEY}.${methodName}`,
      args,
      { timeoutMs }
    );

    if (!res) {
      throw new Error(`Oasis Bridge 方法调用无返回值: ${methodName}`);
    }

    if (res.ok === false) {
      throw new Error(`[OasisEditorBridge ${res.code || "ERROR"}] ${res.message || "未知错误"}`);
    }

    return res.data as T;
  }

  /**
   * 获取当前编辑器可用状态
   */
  public async getAvailability(): Promise<OasisBridgeAvailability> {
    return this.invokeBridgeMethod<OasisBridgeAvailability>("getAvailability");
  }

  /**
   * 获取整树快照
   */
  public async getSnapshot(): Promise<OasisBridgeSnapshot> {
    return this.invokeBridgeMethod<OasisBridgeSnapshot>("getSnapshot");
  }

  /**
   * 获取指定节点详情
   */
  public async getNode(nodeId: string): Promise<OasisBridgeNodeDetails> {
    return this.invokeBridgeMethod<OasisBridgeNodeDetails>("getNode", [nodeId]);
  }

  /**
   * 获取当前选中的节点 ID
   */
  public async getSelectedNode(): Promise<{ selectedNodeId: string | undefined }> {
    return this.invokeBridgeMethod<{ selectedNodeId: string | undefined }>("getSelectedNode");
  }

  /**
   * 列出所有支持的组件清单
   */
  public async listComponents(): Promise<{ components: any[] }> {
    return this.invokeBridgeMethod<{ components: any[] }>("listComponents");
  }

  /**
   * 获取指定组件类型的详细元数据与属性配置
   */
  public async getComponentMetadata(componentType?: string): Promise<{ components: any[] }> {
    return this.invokeBridgeMethod<{ components: any[] }>("getComponentMetadata", [componentType]);
  }

  /**
   * 插入一个新组件
   */
  public async addComponent(input: {
    componentType: string;
    parentId: string;
    index?: number;
    props?: Record<string, unknown>;
    canvas?: boolean;
  }): Promise<{ nodeId: string; node: OasisBridgeNodeDetails }> {
    return this.invokeBridgeMethod("addComponent", [input]);
  }

  /**
   * 移动节点
   */
  public async moveNode(input: {
    nodeId: string;
    parentId: string;
    index: number;
  }): Promise<{ nodeId: string; parentId: string; index: number }> {
    return this.invokeBridgeMethod("moveNode", [input]);
  }

  /**
   * 局部更新节点的 props
   */
  public async setNodeProps(
    nodeId: string,
    patch: Record<string, unknown>
  ): Promise<OasisBridgeNodeDetails> {
    return this.invokeBridgeMethod("setNodeProps", [nodeId, patch]);
  }

  /**
   * 删除节点
   */
  public async deleteNode(nodeId: string): Promise<{ nodeId: string }> {
    return this.invokeBridgeMethod("deleteNode", [nodeId]);
  }

  /**
   * 触发画布内某节点的文字点击
   */
  public async clickNodeElementByText(input: {
    nodeId: string;
    text: string;
    match?: "exact" | "contains";
  }): Promise<any> {
    return this.invokeBridgeMethod("clickNodeElementByText", [input]);
  }

  /**
   * 撤销
   */
  public async undo(): Promise<any> {
    return this.invokeBridgeMethod("undo");
  }

  /**
   * 重做
   */
  public async redo(): Promise<any> {
    return this.invokeBridgeMethod("redo");
  }

  /**
   * 在浏览器内通过单次 CDP evaluate 批量落地声明式嵌套树（含 slots 懒挂载自动唤醒与失败自动 undo 回滚）
   */
  public async applyDeclarativeTree(input: {
    parentId: string;
    nodes: DeclarativeTreeNode[];
    index?: number;
    replaceChildren?: boolean;
    rootProps?: Record<string, unknown>;
  }): Promise<{
    createdCount: number;
    idMap: Record<string, string>;
    serializedNodes: Record<string, any>;
    selectedNodeId?: string;
  }> {
    const payload = JSON.stringify(input);
    const script = `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const getBridge = async (waitMs = 2500) => {
        const deadline = Date.now() + waitMs;
        while (Date.now() < deadline) {
          const cur = window.${OASIS_UI_EDITOR_BRIDGE_KEY};
          if (cur && typeof cur.getAvailability === "function") {
            try {
              const av = cur.getAvailability();
              if (av && av.ok) return cur;
            } catch {}
          }
          await sleep(50);
        }
        return window.${OASIS_UI_EDITOR_BRIDGE_KEY};
      };

      const initialBridge = await getBridge(1500);
      if (!initialBridge || !initialBridge.getAvailability || !initialBridge.getAvailability().ok) {
        return { ok: false, error: "Oasis Bridge 尚未就绪" };
      }
      const input = ${payload};
      const idMap = {};
      let createdCount = 0;
      let executedOps = 0;

      const extractLabelText = (item) => {
        if (!item || typeof item !== "object") return "";
        const lbl = item.label ?? item.header ?? item.title;
        if (typeof lbl === "string") return lbl.trim();
        if (lbl && typeof lbl === "object") {
          return String(lbl.value || lbl.message || "").trim();
        }
        return "";
      };

      const findSlotMeta = (node, slotKey) => {
        const list =
          (Array.isArray(node.props?.tabItem) && node.props.tabItem) ||
          (Array.isArray(node.props?.collapseItem) && node.props.collapseItem) ||
          [];
        const idx = list.findIndex((it) => it && String(it.key) === String(slotKey));
        if (idx >= 0) {
          return { indexKey: String(idx), labelText: extractLabelText(list[idx]) };
        }
        const numIdx = Number(slotKey);
        if (Number.isInteger(numIdx) && numIdx >= 0 && numIdx < list.length) {
          return { indexKey: String(numIdx), labelText: extractLabelText(list[numIdx]) };
        }
        return { indexKey: null, labelText: "" };
      };

      const pickLinkedNodeId = (linked, slotKey, indexKey) => {
        if (!linked || typeof linked !== "object") return undefined;
        if (linked[slotKey]) return linked[slotKey];
        if (indexKey !== null && linked[indexKey]) return linked[indexKey];
        return undefined;
      };

      const resolveSlotNodeId = async (parentNodeId, node, slotKey, initialLinked) => {
        const { indexKey, labelText } = findSlotMeta(node, slotKey);
        const direct = pickLinkedNodeId(initialLinked, slotKey, indexKey);
        if (direct) {
          return { slotNodeId: direct, switched: false };
        }
        await sleep(80);
        const refreshed = await (await getBridge()).getNode(parentNodeId);
        const linked = refreshed?.data?.linkedNodes || {};
        const afterRefresh = pickLinkedNodeId(linked, slotKey, indexKey);
        if (afterRefresh) {
          return { slotNodeId: afterRefresh, switched: false };
        }
        // 懒挂载槽位（如 Tab / Collapse 非首屏页签）：自动点击页签头唤醒
        const bClick = await getBridge();
        if (labelText && typeof bClick?.clickNodeElementByText === "function") {
          let clicked = await bClick.clickNodeElementByText({
            nodeId: parentNodeId,
            text: labelText,
            match: "exact",
          });
          if (!clicked || clicked.ok === false) {
            clicked = await (await getBridge()).clickNodeElementByText({
              nodeId: parentNodeId,
              text: labelText,
              match: "contains",
            });
          }
          if (clicked && clicked.ok !== false) {
            for (let i = 0; i < 12; i++) {
              await sleep(80);
              const after = await (await getBridge()).getNode(parentNodeId);
              const afterLinked = after?.data?.linkedNodes || {};
              const hit = pickLinkedNodeId(afterLinked, slotKey, indexKey);
              if (hit) {
                return { slotNodeId: hit, switched: true };
              }
            }
          }
        }
        throw new Error(\`无法定位节点 [\${parentNodeId}] (\${node.type}) 的槽位 "\${slotKey}"（可能尚未在画布中展开/挂载）\`);
      };

      const hasNestedSlots = (n) => {
        if (!n || typeof n !== "object") return false;
        if (n.slots && Object.keys(n.slots).length > 0) return true;
        if (Array.isArray(n.children)) {
          return n.children.some((c) => hasNestedSlots(c));
        }
        return false;
      };

      const openOverlayIfNeeded = async (nodeId, node) => {
        const isOverlay = node.type === "Dialog" || node.type === "Drawer";
        if (!isOverlay || !hasNestedSlots({ children: node.children, slots: node.slots })) {
          return { opened: false, restoreShowButtonFalse: false };
        }

        const wasHiddenBtn = node.props?.showButton === false;
        if (wasHiddenBtn) {
          await (await getBridge()).setNodeProps(nodeId, { showButton: true });
          executedOps++;
          await sleep(250);
        }

        // 优先用组件自带的按钮文案点击打开弹窗/抽屉
        const candidateTexts = [];
        const rawLabel = node.props?.label ?? node.props?.buttonLabel ?? node.props?.buttonText;
        if (typeof rawLabel === "string" && rawLabel.trim()) candidateTexts.push(rawLabel.trim());
        else if (rawLabel && typeof rawLabel === "object" && rawLabel.value) {
          candidateTexts.push(String(rawLabel.value).trim());
        }
        candidateTexts.push("Open", "打开");

        let clicked = false;
        const bOpen = await getBridge();
        if (typeof bOpen?.clickNodeElementByText === "function") {
          for (const txt of candidateTexts) {
            const c = await (await getBridge()).clickNodeElementByText({ nodeId, text: txt, match: "exact" });
            if (c && c.ok !== false) {
              clicked = true;
              break;
            }
          }
          if (!clicked) {
            for (const txt of candidateTexts) {
              const c = await (await getBridge()).clickNodeElementByText({ nodeId, text: txt, match: "contains" });
              if (c && c.ok !== false) {
                clicked = true;
                break;
              }
            }
          }
        }

        if (clicked) {
          const selector = node.type === "Drawer" ? ".ant-drawer-content" : ".ant-modal-content";
          for (let i = 0; i < 15; i++) {
            await sleep(100);
            const openEl = Array.from(document.querySelectorAll(selector)).find((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            });
            if (openEl) break;
          }
          await sleep(150);
        }

        return { opened: clicked, restoreShowButtonFalse: wasHiddenBtn };
      };

      const closeOverlayAfterFill = async (nodeId, node, state) => {
        if (state.opened) {
          const closeSel = node.type === "Drawer" ? ".ant-drawer-close" : ".ant-modal-close";
          const closeBtns = Array.from(document.querySelectorAll(closeSel)).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          });
          const topClose = closeBtns[closeBtns.length - 1];
          if (topClose && typeof topClose.click === "function") {
            topClose.click();
            await sleep(250);
          }
        }
        if (state.restoreShowButtonFalse) {
          await (await getBridge()).setNodeProps(nodeId, { showButton: false });
          executedOps++;
        }
      };

      const insertNode = async (node, parentId, insertIndex) => {
        const addPayload = {
          componentType: node.type,
          parentId,
          props: node.props || {},
        };
        if (typeof insertIndex === "number") {
          addPayload.index = insertIndex;
        }
        const res = await (await getBridge()).addComponent(addPayload);
        if (!res || res.ok === false || !res.data?.nodeId) {
          throw new Error(
            \`插入组件 [\${node.type}] 到父节点 [\${parentId}] 失败: \${res?.message || "未知错误"}\`
          );
        }
        executedOps++;
        createdCount++;
        const createdId = res.data.nodeId;
        if (node.id) {
          idMap[node.id] = createdId;
        }

        const overlayState = await openOverlayIfNeeded(createdId, node);

        try {
          if (Array.isArray(node.children) && node.children.length > 0) {
            for (const child of node.children) {
              await insertNode(child, createdId, undefined);
            }
          }

          if (node.slots && typeof node.slots === "object") {
            const slotEntries = Object.entries(node.slots);
            let switchedTab = false;
            let latestLinked = res.data?.node?.linkedNodes || {};
            for (const [slotKey, slotChildren] of slotEntries) {
              if (!Array.isArray(slotChildren) || slotChildren.length === 0) continue;
              const resolved = await resolveSlotNodeId(createdId, node, slotKey, latestLinked);
              if (resolved.switched) switchedTab = true;
              for (const child of slotChildren) {
                await insertNode(child, resolved.slotNodeId, undefined);
              }
              const cur = await (await getBridge()).getNode(createdId);
              if (cur?.data?.linkedNodes) latestLinked = cur.data.linkedNodes;
            }
            // 若切换过 Tab 页签，切回默认激活页签
            if (switchedTab && node.type === "Tab" && node.props?.defaultTabActiveKey) {
              const { labelText: defLabel } = findSlotMeta(node, node.props.defaultTabActiveKey);
              const bDef = await getBridge();
              if (defLabel && typeof bDef?.clickNodeElementByText === "function") {
                try {
                  await bDef.clickNodeElementByText({
                    nodeId: createdId,
                    text: defLabel,
                    match: "exact",
                  });
                } catch {}
              }
            }
          }
        } finally {
          await closeOverlayAfterFill(createdId, node, overlayState);
        }

        return createdId;
      };

      try {
        if (input.rootProps && Object.keys(input.rootProps).length > 0) {
          const rootRes = await (await getBridge()).setNodeProps("ROOT", input.rootProps);
          if (!rootRes || rootRes.ok === false) {
            throw new Error(\`更新 ROOT 属性失败: \${rootRes?.message || "未知错误"}\`);
          }
          executedOps++;
        }

        if (input.replaceChildren) {
          const parentInfo = await (await getBridge()).getNode(input.parentId);
          if (!parentInfo || parentInfo.ok === false) {
            throw new Error(\`目标父节点 [\${input.parentId}] 不存在\`);
          }
          const existingChildren = Array.isArray(parentInfo.data?.childIds)
            ? [...parentInfo.data.childIds]
            : [];
          for (const cid of existingChildren) {
            const delRes = await (await getBridge()).deleteNode(cid);
            if (!delRes || delRes.ok === false) {
              throw new Error(\`清理旧子节点 [\${cid}] 失败: \${delRes?.message || "未知错误"}\`);
            }
            executedOps++;
          }
        }

        for (let i = 0; i < input.nodes.length; i++) {
          const idx = typeof input.index === "number" ? input.index + i : undefined;
          await insertNode(input.nodes[i], input.parentId, idx);
        }

        const snap = await (await getBridge()).getSnapshot();
        return {
          ok: true,
          createdCount,
          idMap,
          serializedNodes: snap?.data?.serializedNodes || {},
          selectedNodeId: snap?.data?.selectedNodeId,
        };
      } catch (err) {
        let rolledBackSteps = 0;
        if (executedOps > 0) {
          for (let i = 0; i < executedOps; i++) {
            try {
              const bUndo = await getBridge();
              if (!bUndo || typeof bUndo.undo !== "function") break;
              const u = await bUndo.undo();
              if (u && u.ok !== false) rolledBackSteps++;
            } catch {
              break;
            }
          }
        }
        return {
          ok: false,
          error: err?.message || String(err),
          rolledBackSteps,
          executedOps,
        };
      }
    })()`;

    const result = await this.pageBridge.evaluate<any>(script, { timeoutMs: 45000 });
    if (!result || result.ok === false) {
      const rollbackHint =
        result?.rolledBackSteps > 0
          ? `（已自动 undo 回滚 ${result.rolledBackSteps}/${result.executedOps} 步）`
          : "";
      throw new Error(
        `[applyDeclarativeTree] ${result?.error || "执行失败"}${rollbackHint}`
      );
    }

    return {
      createdCount: result.createdCount,
      idMap: result.idMap || {},
      serializedNodes: result.serializedNodes || {},
      selectedNodeId: result.selectedNodeId,
    };
  }
}
