---
name: oasis-bs-groovy
description: >-
  Oasis 业务服务（BS）Groovy 脚本编写与调试速查：涵盖裸脚本规范、ActionImportCheck 白名单与禁区、注入变量与 BUS/BE 差异、核心平台 API 签名、私有子步骤编排范例及 inspect_bs → save_bs_action → test_bs_action 工作流。
---

# Oasis 业务服务（BS）Groovy 编写速查

## 1. 裸脚本规范与 Import 白名单（`ActionImportCheck`）

- **裸脚本形态**：无 `package`、无顶层 `class`、无 `@Slf4j` / `@Component` / `@Autowired` 注解；通过 `SpringApplicationContext.getBean(...)` 获取 Bean，内部复用逻辑用 `static Type fn(...)` 或 `def fn(...)` 拆分。
- **显式导入**：100% 显式导入具体类，禁止通配符 `import ...*` 与 `import static`。编译期按显式 `import` 前缀放行（支持 `oasis.groovy.import-whitelist` 扩展），未命中抛 `HAS_IMPORT_ERROR`（`30101`）；脚本按内容 MD5 缓存 30 天，禁可变静态字段。
- **JSON 首选**：优先使用 `cn.hutool.json.JSONUtil` / `cn.hutool.json.JSONObject`，或平台封装 `cn.com.tranzvision.oasis.util.JacksonUtil`；避免引入非白名单 `ObjectMapper` / `JsonSlurper`。

**23 条默认允许前缀：**

| 分类 | 允许前缀 |
| :--- | :--- |
| 平台 | `cn.com.tranzvision.oasis`（**硬禁含 `sqlQuery`**） |
| Hutool | `cn.hutool.core.net`、`cn.hutool.core.util`、`cn.hutool.core.date`、`cn.hutool.core.text`、`cn.hutool.json`、`cn.hutool.core.lang`、`cn.hutool.http` |
| Spring | `org.springframework.transaction`、`org.springframework.orm.jpa`、`org.springframework.validation`、`org.springframework.security.crypto`、`org.springframework.util`、`org.springframework.http` |
| 三方 | `org.apache.commons.lang3`、`org.apache.poi`、`org.slf4j`、`com.alibaba.fastjson` |
| JDK/Web | `java.util`、`java.time`、`java.io.File`、`java.nio.charset`、`javax.servlet.http` |

**禁区：**
- 硬禁 `sqlQuery`（忽略大小写），改用 `MapHanderByName` / `ActionUtil`。
- `cn.hutool.core.collection.CollUtil` 不在白名单，改用 `org.springframework.util.CollectionUtils` 或 Groovy 判空。
- 除 `java.io.File` 外的 `java.io.*`（`InputStream` 等）不在白名单；`java.lang.reflect`、`java.net`、`java.sql`、`org.springframework.jdbc`、`com.fasterxml.jackson` 同禁。

## 2. 注入变量、BUS/BE 差异与返回契约

| 变量 | 模式 | 类型 | 要点 |
| :--- | :--- | :--- | :--- |
| `paramMap` | 同步/流式 | `Map<String, Object>` | 业务入参，嵌套 JSON 串不自动展开，用 `paramMap?.k` |
| `rawRequestBody` | 同步/流式 | `String` | 原始请求 JSON 串，适合验签或 `JsonPath.read(...)` |
| `user` | 同步/流式 | `TzUser`（脱敏） | `getId()`/`getAccountId()`/`getTenantId()`/`getUsername()`/`getFullName()`/`getLanguage()`；**`getPortal()`/`getRoles()`/`getApplication()` 恒为 `null`**；完整态通过 `SpringApplicationContext.getBean(BizAuthorization.class).getCurrentUser()` 获取 `cn.com.tranzvision.oasis.common.security.TzUser`（`cn.com.tranzvision.oasis.common.security.BizAuthorization`）；后台可为 `null` |
| `loginUser` | 同步/流式 | `JSONObject` | 脱敏用户 JSON + `token`，未登录为 `{}` |
| `httpServletRequest`/`Response` | 同步/流式 | `HttpServletRequest`/`Response` | 非 Web 线程为 `null`；流式勿写响应流 |
| `i18nMsg` / `currentMsg` | 同步/流式 | `Map` / `HashMap` | 国际化映射（较少直接用，现网主流用 `MessageUtil.getMessage(...)`） |
| `systemParameter` | 同步/流式 | `Map<String, Object>` | 系统参数 `systemParameter["CODE"]` |
| `StringUtils` / `JsonPath` | 同步/流式 | `Class` 绑定 | 免 `import` 调静态方法（含 `Cookie`/`HttpHeaders`） |
| `sink` / `streamTypeKey` / `encodeFrame` | 仅流式 | `FluxSink` / `String` / `GroovyEncodeFrame` | `sink.next(encodeFrame("content", [...]))`、`isCancelled()`、`complete()` |

**BUS 与 BE 脚本入参差异速查（勿互相混用）：**

| 脚本类型 | 主入参变量 | 典型用途 |
| :--- | :--- | :--- |
| `BUS`（业务服务动作） | `paramMap` | 对外或内部编排服务动作，同步必返 `Map` |
| `BE Other`（自定义 BE 动作） | `outFunParmBean.getStrParams()` | 供 `ActionUtil.callBEAction` 调用，需用 `JSONUtil`/`JacksonUtil` 解析 JSON 串 |
| `BE Hook`（生命周期钩子） | `intFunParmBean`、`beBean`、`parentBeId` | 挂载 `beforeInsertEntity` 等 BE 钩子，无 `paramMap` |

**契约：**
- **同步必返 `Map`**：非 `Map` 被静默吞为空 `{}`；`null` 得 `null`。若用 `ApiResponse`（`cn.com.tranzvision.oasis.base.dto.ApiResponse`）封装，须通过 `JSONUtil.parseObj(resp).toBean(Map.class)` 转为 `Map` 返回。
- **流式（`SupportStream='Y'`）忽略返回值**：靠 `sink.next(encodeFrame(...))` 推帧，异常自动发 `error` 帧并关流。
- **必填自行判空**：`IsRequire='Y'` 仅检 `containsKey`，`null`/`""` 仍会放行。
- **BS 无默认事务与私有子步骤编排**：多表写库显式开 `JpaTransactionManager`；`/api/bs` 强校验 `IsOpen='Y'`，复杂流程可拆为「1 个 `IS_OPEN='Y'` 主入口 + 多个 `IS_OPEN='N'` 同服务私有子步骤」，主入口通过 `ActionUtil.callBusAction` 编排调用（绕过 `IS_OPEN` 并自动加入外层 JPA 事务）。

## 3. 高频平台 API

1. **`MapHanderByName`**（缺 `l`，`cn.com.tranzvision.oasis.common.basecode.entity.MapHanderByName`）：
   - `searchObjById(be, flds, id, ds)` / `searchObjByCondition(be, flds, ds, cond)`
   - `searchListByCondition(be, flds, sort, ds, cond[, pageNo, pageSize])` -> `["root": List, "total": Int]`
   - `searchListByIdList(be, flds, idList, ds)` / `searchListByConditionBuilder(be, flds, sort, ds, builder)` / `searchCount(be, ds, cond)`
   - `insertEntity(be, data)` / `insertEntityList(be, list)` / `batchInsertList(be, list)`
   - `updateEntityById(be, id, ds, data)`（乐观锁带 `"ModificationNumber-value"`）
   - `updateEntityByIdList(be, ds, idList, data)`（`idList` 非空，免版本号局部更新）
   - `updateEntityByCondition(be, ds, cond, data)` / `batchUpdateList(be, list)`
   - `deleteEntityById(be, id, ds)` / `deleteEntityByCondition(be, ds, cond)`
   - `stringValueOf(val)`（安全转字符串）；写字段带 `-value`；条件成对 `"F-value"` + `"F-operator": OperatorTypeEnum.EQ.operator()`（`EQ`/`NOT_EQ`/`GT`/`GE`/`LT`/`LE`/`LIKE`/`IN`/`NULL`/`NOT_NULL`）。
2. **`ActionUtil`**（`cn.com.tranzvision.oasis.common.code.ActionUtil`）：
   - 须通过 `SpringApplicationContext.getBean(ActionUtil.class)` 获取实例调用（勿静态调用）。
   - `callBusAction(actionCode, bsName, Map)`（`actionCode` 在前，`bsName` 在后，绕过 `IS_OPEN`）
   - `callBusAction(actionCode, bsName, String... params)`
   - `callBEAction(actionCode, beName, OutFunParmBean)`（仅 `Custom`，禁 `Hook`）
3. **`SpringApplicationContext` + 事务**：
   - `SpringApplicationContext.getBean(Class<T>)` / `getBean(name, Class<T>)`（`cn.com.tranzvision.oasis.util.SpringApplicationContext`）
   - `JpaTransactionManager` + `DefaultTransactionDefinition(PROPAGATION_REQUIRED)` -> `getTransaction` / `commit` / `rollback`。
4. **`FrameException` / `BaseErrorCode` / `ApiResponse`**：
   - 支持两种构造器：`new FrameException(BaseErrorCode.PARAM_ERROR, "提示")` 与 `new FrameException(BaseErrorCode.PARAM_ERROR.getCode(), "提示")`（透传前端；其余异常兜底 `SYSTEM_EXCEPTION`）。
   - `BaseErrorCode`（`cn.com.tranzvision.oasis.common.basecode.util.BaseErrorCode`）：`PARAM_ERROR("1111")`、`REQUIRE_PARAM_NOT_EXISTENT("1108")`、`PARAM_TYPE_ERROR("1109")`、`DATA_IRREGULARITY("1104")`、`THE_DATA_DOES_NOT_EXIST("1206")`、`NO_DATA("1204")`、`SYSTEM_EXCEPTION("2000")`。
5. **日志、i18n、值列表、多租户与集成中心**：
   - **日志**：`Logger log = LoggerFactory.getLogger()`（`cn.com.tranzvision.oasis.common.baseconf.log.factory.LoggerFactory` + `org.slf4j.Logger`）。
   - **国际化**：`MessageUtil.getMessage("Bundle.Key")`（`cn.com.tranzvision.oasis.common.i18n.util.MessageUtil`）。
   - **值列表翻译/校验**：`TransformCollectionService`（`cn.com.tranzvision.oasis.common.func.service.TransformCollectionService`），常用 `transform(code, lang)`、`transformList(codes, lang)`、`checkTransformValue(value, code)`。
   - **多租户上下文**：`TenantContextHolder.getTenantId()`（`cn.com.tranzvision.oasis.common.security.tenant.TenantContextHolder`）。
   - **外部接口集成**：`IntegrationExecutor.execute(integrationCode, tenantId, params)`（`cn.com.tranzvision.oasis.integration.engine.api.IntegrationExecutor`），优先走集成中心，不在脚本中硬编码第三方 URL 与密钥。
   - **JSON 工具**：`cn.hutool.json.JSONUtil` / `cn.hutool.json.JSONObject`（首选），或 `cn.com.tranzvision.oasis.util.JacksonUtil`。

## 4. 高复用范例模板

### 列表查询 + 值列表翻译 + 平台日志 + 完整用户
```groovy
import cn.com.tranzvision.oasis.common.basecode.entity.MapHanderByName
import cn.com.tranzvision.oasis.common.basecode.util.BaseErrorCode
import cn.com.tranzvision.oasis.common.basecode.util.OperatorTypeEnum
import cn.com.tranzvision.oasis.common.baseconf.log.factory.LoggerFactory
import cn.com.tranzvision.oasis.common.func.service.TransformCollectionService
import cn.com.tranzvision.oasis.common.security.BizAuthorization
import cn.com.tranzvision.oasis.common.security.TzUser
import cn.com.tranzvision.oasis.exception.FrameException
import cn.com.tranzvision.oasis.util.SpringApplicationContext
import org.apache.commons.lang3.StringUtils
import org.slf4j.Logger

Logger log = LoggerFactory.getLogger()
MapHanderByName mh = SpringApplicationContext.getBean(MapHanderByName.class)
TransformCollectionService trans = SpringApplicationContext.getBean(TransformCollectionService.class)
TzUser currentUser = SpringApplicationContext.getBean(BizAuthorization.class)?.getCurrentUser()

String unitId = StringUtils.trimToNull(paramMap?.unitId as String)
if (unitId == null) throw new FrameException(BaseErrorCode.PARAM_ERROR, "unitId 不能为空")
String lang = currentUser?.getLanguage() ?: "zh-CN"

def cond = ["UnitId-value": unitId, "UnitId-operator": OperatorTypeEnum.EQ.operator()]
Map<String, Object> pageRes = mh.searchListByCondition(
    "TZUnitAddress", "Id,Type,Country,City,Address", ["Created": "DESC"], null, cond, 1, 50
)
def typeOptions = trans.transform("ADDRESS_TYPE", lang)
log.info("查询地址完成 unitId={}, count={}", unitId, (pageRes?.get("root") as List)?.size() ?: 0)
return [items: pageRes?.get("root") ?: [], total: pageRes?.get("total") ?: 0, typeOptions: typeOptions ?: []]
```

### 多表写入 + JPA 事务 + i18n 异常
```groovy
import cn.com.tranzvision.oasis.common.basecode.entity.MapHanderByName
import cn.com.tranzvision.oasis.common.basecode.util.BaseErrorCode
import cn.com.tranzvision.oasis.common.baseconf.log.factory.LoggerFactory
import cn.com.tranzvision.oasis.common.i18n.util.MessageUtil
import cn.com.tranzvision.oasis.exception.FrameException
import cn.com.tranzvision.oasis.util.SpringApplicationContext
import org.apache.commons.lang3.StringUtils
import org.slf4j.Logger
import org.springframework.orm.jpa.JpaTransactionManager
import org.springframework.transaction.TransactionDefinition
import org.springframework.transaction.TransactionStatus
import org.springframework.transaction.support.DefaultTransactionDefinition

Logger log = LoggerFactory.getLogger()
MapHanderByName mh = SpringApplicationContext.getBean(MapHanderByName.class)
JpaTransactionManager tx = SpringApplicationContext.getBean(JpaTransactionManager.class)
TransactionStatus st = tx.getTransaction(new DefaultTransactionDefinition(TransactionDefinition.PROPAGATION_REQUIRED))
try {
    String ownerId = StringUtils.trimToNull(paramMap?.ownerId as String)
    if (ownerId == null) {
        throw new FrameException(BaseErrorCode.PARAM_ERROR.getCode(), MessageUtil.getMessage("Common.OwnerIdRequired"))
    }
    def addr = mh.insertEntity("TZAddress", ["City-value": paramMap?.city, "Address-value": paramMap?.address])
    mh.insertEntity("TZUnitAddress", ["UnitId-value": ownerId, "AddressId-value": addr.get("Id")])
    tx.commit(st)
    return [ok: true, addressId: addr.get("Id")]
} catch (FrameException e) {
    tx.rollback(st); log.error("业务校验失败: code={}, msg={}", e.getCode(), e.getMessage()); throw e
} catch (Exception e) {
    tx.rollback(st); log.error("保存失败已回滚", e)
    throw new FrameException(BaseErrorCode.SYSTEM_EXCEPTION, e.getMessage())
}
```

### 私有子步骤编排（主 `IS_OPEN='Y'` 调子 `IS_OPEN='N'`）+ 乐观锁更新
```groovy
import cn.com.tranzvision.oasis.common.basecode.entity.MapHanderByName
import cn.com.tranzvision.oasis.common.basecode.util.BaseErrorCode
import cn.com.tranzvision.oasis.common.code.ActionUtil
import cn.com.tranzvision.oasis.exception.FrameException
import cn.com.tranzvision.oasis.util.SpringApplicationContext
import org.apache.commons.lang3.StringUtils

MapHanderByName mh = SpringApplicationContext.getBean(MapHanderByName.class)
ActionUtil au = SpringApplicationContext.getBean(ActionUtil.class)

String recordId = trimText(paramMap, "id")
if (recordId == null) throw new FrameException(BaseErrorCode.PARAM_ERROR, "id 不能为空")

// 调用同服务私有子步骤（IS_OPEN='N'，自动加入外层事务）
Map<String, Object> subRes = (Map<String, Object>) au.callBusAction(
    "saveCompanySubStep", "DemoOrderBSService", [recordId: recordId, company: paramMap?.company]
)
Map<String, Object> cur = mh.searchObjById("DemoOrder", "Id,ModificationNumber", recordId, null)
if (cur == null || cur.isEmpty()) throw new FrameException(BaseErrorCode.THE_DATA_DOES_NOT_EXIST, "记录不存在")

mh.updateEntityById("DemoOrder", recordId, null, [
    "CompanyId-value"         : subRes?.get("companyId"),
    "ModificationNumber-value": cur.get("ModificationNumber")
])
return [ok: true, recordId: recordId, companyId: subRes?.get("companyId")]

static String trimText(Map src, String key) {
    return (src == null || src.get(key) == null) ? null : StringUtils.trimToNull(src.get(key).toString())
}
```

### 集成中心外部调用 + 多租户 + `ApiResponse -> Map`
```groovy
import cn.com.tranzvision.oasis.base.dto.ApiResponse
import cn.com.tranzvision.oasis.common.baseconf.log.factory.LoggerFactory
import cn.com.tranzvision.oasis.common.security.tenant.TenantContextHolder
import cn.com.tranzvision.oasis.integration.engine.api.IntegrationExecutor
import cn.com.tranzvision.oasis.util.SpringApplicationContext
import cn.hutool.json.JSONUtil
import org.slf4j.Logger

Logger log = LoggerFactory.getLogger()
IntegrationExecutor executor = SpringApplicationContext.getBean(IntegrationExecutor.class)
String tenantId = TenantContextHolder.getTenantId()

Object raw = executor.execute("EXTERNAL_SEARCH_API", tenantId, [keyword: paramMap?.keyword ?: ""])
log.info("集成调用完成 tenantId={}", tenantId)
ApiResponse resp = ApiResponse.builder().code("0").msg("").data(raw).build()
return JSONUtil.parseObj(resp).toBean(Map.class)
```

### SSE 流式推帧（`SupportStream='Y'`）
```groovy
String prompt = (paramMap?.prompt ?: "") as String
if (StringUtils.isBlank(prompt)) { sink.next(encodeFrame("error", [errorMsg: "prompt 不能为空"])); sink.complete(); return }
if (!sink.isCancelled()) sink.next(encodeFrame("content", [text: "处理中：" + prompt]))
sink.next(encodeFrame("finished", [:])); sink.complete()
```

## 5. 标准工作流

1. **`inspect_bs`**：先查目标 BS 现状（确认非 `source`）或按 `keyword` 查现网活范例（如 `inspect_bs({ bsName: "EventEngineService", includeCode: true })`）。
2. **`save_bs_action`**：幂等建/更 `BusService`、`DynamicCodeArtifact`（`GROOVY`）、`BusAction`（`script`，更新不传 `ActionCode-value`）及 `BusActionParam`，自动补刀刷新 `BsAction:info` 缓存。**注意：同一动作内 `input` 与 `output` 不可使用相同 `paramName`（数据库 `TZ_BUSACTION_PARAM` 存在 `(ACTION_ID, PARAM_NAME)` 唯一约束）；参数 `dataType` 合法枚举值为 `String` / `Number` / `Json` / `Map` / `Object` / `boolean` / `Datetime`。**
3. **`test_bs_action`**：调 `/api/com/bus/{bsName}/action-execute/{actionCode}`（绕过 `IsOpen`）验证白名单、编译与返回值。**注意：服务端真实执行（非干跑），写库脚本务必用测试入参或先征求用户确认。**
