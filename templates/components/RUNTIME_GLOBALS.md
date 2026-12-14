# Oasis 配置器左侧「函数/常量」速查表

在 Oasis 变量 / JS 编辑器（`JSExpression`、`JSFunction`、事件 `code`、`ServiceData.customFunction`）中，左侧「函数/常量」面板提供的全局对象与函数可直接调用（类型定义见 [runtime-globals.ts](./runtime-globals.ts)）。

> 对应 Oasis 源码：
> - `oasis-tools/.../configurators/advanced/function-metadata/`
> - `base/src/client/script/index.ts` (`RuntimeScriptType`)

---

## 1. 总览清单

| 全局标识 | 编辑器显示名称 | 类型 | 核心成员 / 签名 |
| :--- | :--- | :--- | :--- |
| **`confirm`** | 确认框 | 对象 | `showConfirm({ title, content, onOk, onCancel })`、`updateConfirm(...)`、`closeConfirm()` |
| **`env`** | 环境变量 | 对象 | `NEXT_PUBLIC_LOGIN_URL`、`APP_CODE` |
| **`excel`** | excel工具 | 对象 | `excelJsonToExcel({ header, data, filename?, merges?, autoWidth? })` |
| **`flow`** | 流 | 对象 | `flows`、`currentFlow`、`checkBeforeExecuteFlow`、`start`、`commit`、`rollback`、`terminate`、`retry`、`syncStartByDefId`、`syncStart`、`syncCommit`、`syncRollback`、`syncTerminate`、`syncRetry` |
| **`lib`** | 工具包 | 对象 | `lodash`、`dayjs`、`downloadFile(fileId, fileName?)` |
| **`locale`** | 国际化 | 对象 | `current`、`languages`、`change(lang)` |
| **`action`** | 动作 | 对象 | `exec({ actionCode, input })` |
| **`request`** | 网络请求 | 函数 | `request({ url, method?, params?, body? }).then(res => ...)` |
| **`streamRequest`** | 流式请求 | 函数/对象 | `{ post, get, loading, abort }` |
| **`sendMessage`** | 提示消息 | 函数 | `sendMessage(content, level?)`（`info` / `success` / `warning` / `error` / `loading`） |
| **`user`** | 登录用户 | 对象 | `id`、`name`、`permissions`、`roles`、`language`、`positions.primaryPosition` / `currentPosition`（含 `positionId`、`positionName`、`buId`、`buName`、`buCode`、`characterId`） |
| **`siteConfig`** | 站点配置 | 对象 | `tenantId`、`siteId`、`name`、`siteName`、`sitePath`、`siteCookieDomain`、`characterType`、`siteEnable`、`resources` |
| **`router`** | 内置路由跳转 | 对象 | `push(href, newTab?)`、`replace(href)`、`back()`、`remove()`、`searchParams`、`location`、`buildUrl(pathname, params, oriParams?, mergeStrategy?)` |
| **`nativeRouter`** | 浏览器跳转 | 对象 | `push(url)`、`replace(url)`、`back()`、`forward()`、`refresh()`、`prefetch(url)` |
| **`pageTag`** | 页签管理 | 函数/对象 | `const { updateTitle } = pageTag; updateTitle(title, path?)` |
| **`pageAlias`** | 跨页方法别名 | 对象 | `publish(alias, handler, options?)`、`unpublish(alias?)`、`invoke(alias, payload?, options?)`、`has(alias)`、`list()` |
| **`packagingProgress`** | `packagingProgress` | 对象 | `show(params?)`、`close()` |
| **`engineProgress`** | `engineProgress` | 对象 | `show(params?)`、`close()` |
| **`send`** | `send` | 对象 | `show(params?)`、`close()` |

---

## 2. 高频使用示例

### 2.1 网络请求与轻提示
```js
const res = await request({
  url: "/com/TZConsumerLeads/TZConsumerLeads/searchList",
  method: "GET",
  params: {
    tzParams: JSON.stringify({ resultFld: "Id,Name", page: 1, limit: 20 }),
  },
});
sendMessage("加载成功", "success");
```
> 注意：`request` 的 `url` **省略 `/api` 前缀**。

### 2.2 确认框与二次确认
```js
confirm.showConfirm({
  title: "确认删除",
  content: "删除后不可恢复，是否继续？",
  onOk: async () => {
    await request({ url: "/com/bm/be/deleteObj/" + id, method: "POST", body: { dataset: "" } });
    sendMessage("删除成功", "success");
  },
});
```

### 2.3 路由跳转、关闭页签与读取 URL 参数
```js
const id = router?.searchParams?.get("Id");
// 当前 App 内部页签打开
router.push(router.buildUrl("/lead/detail", { Id: id }));
// 第二个参数 newTab = true 时在浏览器新标签页打开
router.push(router.buildUrl("/lead/detail", { Id: id }), true);
// 关闭当前 App 页签（常在详情页提交成功后配合 pageAlias.invoke 使用）
router.remove();
```

### 2.4 更新页签标题与文件下载
```js
pageTag.updateTitle("线索详情 - " + (context.leadDetail?.Name || ""));
lib.downloadFile(fileId, "导出报表.xlsx");
```

### 2.5 流式请求
```js
const { post, loading, abort } = streamRequest;
post(
  { url: "/ai/chat/stream", body: { prompt: "你好" } },
  { onReceived: (chunk) => { /* 处理流式分片 */ } },
);
```

### 2.6 跨页面方法别名 (`pageAlias`) 与 `PageRoot.onLoad` 联动

适用于“列表页打开详情页 -> 详情页保存/删除并关闭当前页签 -> 列表页自动刷新”等跨页签、同源跨窗口通信场景。

**核心签名与行为：**
- `pageAlias.publish(alias, handler, { timing?, coalesce? }) => () => void`：自动绑定当前页 `pageId`，页签卸载时自动注销并清理队列，返回手动注销函数。
  - `timing`：目标页在后台缓存态时的默认执行时机，默认 `"onActivate"`（切回该页签且浏览器标签页可见时自动执行），可选 `"immediate"`（后台立即执行）。
  - `coalesce`：延迟执行模式下，同一页签同一别名多次被调用时是否合流为最后一次 `payload`，默认 `true`。
- `pageAlias.invoke(alias, payload?, { timing?, target?, scope? }) => Promise<PageAliasInvokeResult>`：
  - `timing`：可选，覆盖发布端声明的 `"onActivate"` / `"immediate"`。
  - `target`：本地命中多个存活页签时的目标策略，默认 `"all"`（广播全部），可选 `"latest"`（仅最新注册页签）。
  - `scope`：跨窗口透传范围，默认 `"all"`（当前 SPA + 按 `siteId + appCode` 隔离的同源 `BroadcastChannel`），可选 `"local"`（仅当前 SPA）。
  - IDE 画布编辑态下为安全空操作（返回 `{ ok: false, matchedCount: 0, invokedCount: 0, deferredCount: 0, broadcasted: false, results: [], reason: "not_supported" }`），绝不抛异常。
- `pageAlias.unpublish(alias?)`：注销当前页签发布的指定别名；不传参数时注销当前页签发布的全部别名。
- `pageAlias.has(alias)` / `pageAlias.list()`：检查别名是否存在存活注册 / 列出当前 SPA 内全部存活别名（便于排障）。

**列表页 `PageRoot.events`（`onLoad` 仅在 App 宿主触发，IDE 画布编辑态不触发）：**
```json
{
  "events": [
    {
      "trigger": "onLoad",
      "code": "pageAlias.publish('order.list.refresh', () => {\n  context.orderGrid?.refreshGrid();\n});"
    }
  ]
}
```

**详情页提交成功后触发刷新并关闭当前页签（两种写法）：**
```js
// 写法 A：在 .then(res => ...) 非 async 回调中——直接同步调用，切勿误写 await！
context.orderForm.submitForm().then((res) => {
  sendMessage("保存成功", "success");
  pageAlias.invoke("order.list.refresh");
  router.remove();
});

// 写法 B：在事件顶层（本身支持 async）或显式 async 函数体内——可按需 await 结果
await context.orderForm.submitForm();
sendMessage("保存成功", "success");
await pageAlias.invoke("order.list.refresh");
router.remove();
```

**避坑要点：**
1. **必须用箭头函数动态读取 `context`**：`publish` 回调应写 `() => context.<gridAlias>?.refreshGrid()`，禁止在 `onLoad` 顶层提前缓存 `const grid = context.orderGrid; pageAlias.publish('...', () => grid.refreshGrid())` 导致闭包过期。
2. **非 `async` 回调中禁止写 `await`**：在 `.then(res => { ... })` 等普通回调中直接同步调用 `pageAlias.invoke(...)` 即可，误写 `await` 会触发 JS 语法错误；若确需等待返回值，应将回调声明为 `async (res) => { ... }` 或在事件顶层使用 `await`。
3. **IDE 画布态不触发 `onLoad`**：`PageRoot.onLoad` 仅在 `host === "App"` 运行时生效，验证跨页刷新需在 App 运行态页签或同源多窗口中实测。
