---
name: oasis-groovy
description: >-
  Oasis BS 与 BE（Hook / Other）Groovy 动态脚本编写与调试速查：涵盖裸脚本规范、23 条 ActionImportCheck 白名单、MapHanderByName 与高频平台 API、BUS / BE Hook / BE Other 契约差异、inspect_action -> save_action -> test_action 统一工作流，以及按需加载的 BS / BE 模板参考。
---

# Oasis Groovy 动作脚本编写速查（BS + BE）

## 1. 裸脚本规范与 Import 白名单（`ActionImportCheck`）

- 裸脚本形态：无 `package`、无顶层 `class`、无 `@Slf4j` / `@Component` / `@Autowired` 注解；通过 `SpringApplicationContext.getBean(...)` 获取 Bean，内部复用逻辑用 `static Type fn(...)` 或 `def fn(...)` 拆分。
- 显式导入：100% 显式导入具体类，禁止通配符 `import ...*` 与 `import static`。编译期按显式 `import` 前缀放行（支持 `oasis.groovy.import-whitelist` 扩展），未命中抛 `HAS_IMPORT_ERROR`（`30101`）；脚本按内容 MD5 缓存 30 天，禁可变静态字段。
- JSON 首选：优先使用 `cn.hutool.json.JSONUtil` / `cn.hutool.json.JSONObject`，或平台封装 `cn.com.tranzvision.oasis.util.JacksonUtil`；避免引入非白名单 `ObjectMapper` / `JsonSlurper`（保证跨环境可移植）。

23 条默认允许前缀：

| 分类 | 允许前缀 |
| :--- | :--- |
| 平台 | `cn.com.tranzvision.oasis`（硬禁含 `sqlQuery`） |
| Hutool | `cn.hutool.core.net`、`cn.hutool.core.util`、`cn.hutool.core.date`、`cn.hutool.core.text`、`cn.hutool.json`、`cn.hutool.core.lang`、`cn.hutool.http` |
| Spring | `org.springframework.transaction`、`org.springframework.orm.jpa`、`org.springframework.validation`、`org.springframework.security.crypto`、`org.springframework.util`、`org.springframework.http` |
| 三方 | `org.apache.commons.lang3`、`org.apache.poi`、`org.slf4j`、`com.alibaba.fastjson` |
| JDK/Web | `java.util`、`java.time`、`java.io.File`、`java.nio.charset`、`javax.servlet.http` |

禁区：

- 硬禁 `sqlQuery`（忽略大小写），改用 `MapHanderByName` / `ActionUtil`。
- `cn.hutool.core.collection.CollUtil` 不在白名单，改用 `org.springframework.util.CollectionUtils` 或 Groovy 判空。
- 除 `java.io.File` 外的 `java.io.*`（`InputStream` 等）不在白名单；`java.lang.reflect`、`java.net`、`java.sql`、`org.springframework.jdbc`、`com.fasterxml.jackson` 同禁。

## 2. `BUS` / `BE Hook` / `BE Other` 契约速查表

| 维度 | `BUS`（`scope="bs"`） | `BE Hook`（`scope="be"`, `Hook`） | `BE Other`（`scope="be"`, `Other`） |
| :--- | :--- | :--- | :--- |
| 主入参变量 | `paramMap`、`rawRequestBody` | `intFunParmBean`、`beBean` | `outFunParmBean`、`beBean` |
| 入参读取 | `paramMap?.key` | `getFieldNameList()`/`getFieldDataList()`/`getStrParams()` | `outFunParmBean.getStrParams()`（需 JSON 解析） |
| 父实体 ID | 业务入参传递 | `intFunParmBean.getParentBeId()` | `outFunParmBean.getParentBeId()` |
| 返回契约 | 同步必返 `Map`；流式用 `sink.next(encodeFrame(...))` | `after*` 必写 `intFunParmBean.setAfterRsMap(...)`，否则接口返回 `null` | 必返 `Map` |
| 默认事务 | 无（多表写库须开 `JpaTransactionManager`） | 写操作 Hook 默认已在 BE 事务内；查询/状态机无默认事务 | 无（写库须显式开 `JpaTransactionManager`） |
| `IsOpen` | `/api/bs` 强校验 `IsOpen='Y'` | 固定 `IsOpen='N'`（不直调） | 入口按权限校验，不校验 `IsOpen`（新建默认 `Y`） |
| 参数配置 | 支持 `BusActionParam` | 不支持（禁传 `params`） | 支持 `BusActionParam`（7 参 `callBEAction` 按序校验） |
| 覆盖源码 | 禁覆盖 `source` 动作 | 禁覆盖 `source` | 显式传 `allowOverrideSource: true` 可覆盖 Java 源码 |

通用环境绑定（三种脚本共用）：

- `user`：脱敏 `TzUser`（`getId()`/`getAccountId()`/`getTenantId()`/`getUsername()`/`getFullName()`/`getLanguage()`；`getPortal()`/`getRoles()`/`getApplication()` 恒为 `null`，完整态通过 `SpringApplicationContext.getBean(BizAuthorization.class).getCurrentUser()` 获取）。
- `loginUser`（`JSONObject`）、`httpServletRequest`/`Response`（非 Web 线程为 `null`）、`i18nMsg`/`currentMsg`、`systemParameter`、`StringUtils`/`JsonPath`（免 `import` 调静态方法）。

## 3. 高频平台 API

1. `MapHanderByName`（缺 `l`，`cn.com.tranzvision.oasis.common.basecode.entity.MapHanderByName`）：
   - `searchObjById(be, flds, id, ds)` / `searchObjByCondition(be, flds, ds, cond)`
   - `searchListByCondition(be, flds, sort, ds, cond[, pageNo, pageSize])` -> `["root": List, "total": Int]`
   - `searchListByIdList(be, flds, idList, ds)` / `searchListByConditionBuilder(be, flds, sort, ds, builder)` / `searchCount(be, ds, cond)`
   - `insertEntity(be, data)` / `insertEntityList(be, list)` / `batchInsertList(be, list)`
   - `updateEntityById(be, id, ds, data)`（乐观锁带 `"ModificationNumber-value"`）
   - `updateEntityByIdList(be, ds, idList, data)`（`idList` 非空，免版本号局部更新）
   - `updateEntityByCondition(be, ds, cond, data)` / `batchUpdateList(be, list)`
   - `deleteEntityById(be, id, ds)` / `deleteEntityByCondition(be, ds, cond)`
   - `stringValueOf(val)`；写字段带 `-value`；条件成对 `"F-value"` + `"F-operator": OperatorTypeEnum.EQ.operator()`（`EQ`/`NOT_EQ`/`GT`/`GE`/`LT`/`LE`/`LIKE`/`IN`/`NULL`/`NOT_NULL`）。
2. `ActionUtil`（`cn.com.tranzvision.oasis.common.code.ActionUtil`，经 `SpringApplicationContext.getBean(ActionUtil.class)` 获取）：
   - `callBusAction(actionCode, bsName, Map)` / `callBusAction(actionCode, bsName, String... params)`（`actionCode` 在前，绕过 `IS_OPEN`）
   - `callBEAction(actionCode, beName, OutFunParmBean)`（仅 `Other`，禁 `Hook`）
3. `SpringApplicationContext` + 事务：
   - `SpringApplicationContext.getBean(Class<T>)` / `getBean(name, Class<T>)`（`cn.com.tranzvision.oasis.util.SpringApplicationContext`）
   - `JpaTransactionManager` + `DefaultTransactionDefinition(TransactionDefinition.PROPAGATION_REQUIRED)` -> `getTransaction` / `commit` / `rollback`。
4. `FrameException` / `BaseErrorCode` / `ApiResponse`：
   - `new FrameException(BaseErrorCode.PARAM_ERROR, "提示")` 或 `new FrameException(BaseErrorCode.PARAM_ERROR.getCode(), "提示")`（透传前端并触发外层事务回滚）。
   - 常用 `BaseErrorCode`：`PARAM_ERROR("1111")`、`REQUIRE_PARAM_NOT_EXISTENT("1108")`、`PARAM_TYPE_ERROR("1109")`、`DATA_IRREGULARITY("1104")`、`THE_DATA_DOES_NOT_EXIST("1206")`、`NO_DATA("1204")`、`FAILED_TO_ADD_DATA`、`FAILED_TO_DELETE_DATA`、`SYSTEM_EXCEPTION("2000")`。
5. 日志、i18n、值列表、单号、多租户与集成中心：
   - 日志：`Logger log = LoggerFactory.getLogger()`（`cn.com.tranzvision.oasis.common.baseconf.log.factory.LoggerFactory` + `org.slf4j.Logger`）。
   - 国际化：`MessageUtil.getMessage("Bundle.Key")`（`cn.com.tranzvision.oasis.common.i18n.util.MessageUtil`）。
   - 值列表：`TransformCollectionService`（`transform` / `transformList` / `checkTransformValue`）。
   - 流水号/雪花 ID：`GetSeqNum.getSeqNum(...)`、`CreateSnowID`。
   - 多租户：`TenantContextHolder.getTenantId()`。
   - 外部集成：`IntegrationExecutor.execute(integrationCode, tenantId, params)`（禁硬编码第三方 URL 与密钥）。

## 4. 统一工作流（`inspect_action` -> `save_action` -> `test_action`）

1. `inspect_action`：
   - BS：`inspect_action({ scope: "bs", bsName: "...", includeCode: true })` 或 `inspect_action({ scope: "bs", keyword: "..." })`。
   - BE：`inspect_action({ scope: "be", beName: "...", beActionType: "Hook", includeCode: true })` 或 `inspect_action({ scope: "be", keyword: "..." })`。
2. `save_action`：
   - 幂等创建/更新 `BusAction`、`DynamicCodeArtifact`（`GROOVY`）及 `BusActionParam`，自动避开更新传 `ActionCode-value` / `ActionLevel-value` / `Code-value` 与 BE Hook `afterInsertEntity` 覆盖工件坑，并在参数变更后自动补刀刷缓存。
   - 同一动作内 `input` 与 `output` 不可重名（`(ACTION_ID, PARAM_NAME)` 唯一约束）；`dataType` 合法枚举：`String` / `Number` / `Json` / `Map` / `Object` / `boolean` / `Datetime`。
   - 关注返回的非阻断静态软警告 `warnings[]`（`sqlQuery`、顶层 `package/class`、`after*` 缺 `setAfterRsMap`、变量混用、BE Other 写库未开事务）。
3. `test_action`：
   - BS：`test_action({ scope: "bs", bsName, actionCode, params })` 调 `/api/com/bus/{bsName}/action-execute/{actionCode}`。
   - BE Other：`test_action({ scope: "be", beName, actionCode, params })` 调 `/api/com/be/{beName}/action-execute/{actionCode}`。
   - BE Hook：禁止直调，`test_action` 会直接拒绝并返回对应标准 CRUD 触发验证指引。
   - 注意：服务端真实执行（非 dry-run），且 BS 与 BE Other 均无默认事务回滚，写库脚本务必用隔离测试入参或先征求用户确认。

## 5. 按需参考模板（渐进披露）

- 编写 BS 动作（同步查询、事务写入、私有子步骤编排、集成中心调用、SSE 流式推帧）：先读 [references/bs-templates.md](references/bs-templates.md)。
- 编写 BE Hook 或 BE Other（25 个合法 Hook 全表、事务与 `setAfterRsMap` 红线、`beforeInsertEntity` / `afterUpdateEntity` / `beforeDeleteEntity` / `BE Other` 模板）：先读 [references/be-templates.md](references/be-templates.md)。
