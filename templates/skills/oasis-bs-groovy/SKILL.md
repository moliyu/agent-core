---
name: oasis-bs-groovy
description: >-
  Oasis 业务服务（BS）Groovy 脚本编写与调试速查：涵盖 ActionImportCheck 白名单与禁区、注入变量与返回契约、四大平台 API 签名、5 段范例及 inspect_bs → save_bs_action → test_bs_action 工作流。
---

# Oasis 业务服务（BS）Groovy 编写速查

## 1. Import 白名单与禁区（`ActionImportCheck`）

编译期按显式 `import` 前缀放行（支持 `oasis.groovy.import-whitelist` 扩展），未命中抛 `HAS_IMPORT_ERROR`（`30101`）。显式导具体类；按内容 MD5 缓存 30 天，禁可变静态字段。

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

## 2. 注入变量与返回契约

| 变量 | 模式 | 类型 | 要点 |
| :--- | :--- | :--- | :--- |
| `paramMap` | 同步/流式 | `Map<String, Object>` | 业务入参，嵌套 JSON 串不自动展开，用 `paramMap?.k` |
| `rawRequestBody` | 同步/流式 | `String` | 原始请求 JSON 串，适合验签或 `JsonPath.read(...)` |
| `user` | 同步/流式 | `TzUser`（脱敏） | `getId()`/`getAccountId()`/`getTenantId()`/`getUsername()`/`getFullName()`/`getLanguage()`；**`getPortal()`/`getRoles()`/`getApplication()` 恒为 `null`**（完整态调 `BizAuthorization.getCurrentUser()`）；后台可为 `null` |
| `loginUser` | 同步/流式 | `JSONObject` | 脱敏用户 JSON + `token`，未登录为 `{}` |
| `httpServletRequest`/`Response` | 同步/流式 | `HttpServletRequest`/`Response` | 非 Web 线程为 `null`；流式勿写响应流 |
| `i18nMsg` / `currentMsg` | 同步/流式 | `Map` / `HashMap` | `currentMsg[msgSet][msgKey]`（回退 `zh-CN`） |
| `systemParameter` | 同步/流式 | `Map<String, Object>` | 系统参数 `systemParameter["CODE"]` |
| `StringUtils` / `JsonPath` | 同步/流式 | `Class` 绑定 | 免 `import` 调静态方法（含 `Cookie`/`HttpHeaders`） |
| `sink` / `streamTypeKey` / `encodeFrame` | 仅流式 | `FluxSink` / `String` / `GroovyEncodeFrame` | `sink.next(encodeFrame("content", [...]))`、`isCancelled()`、`complete()` |

**契约：**
- **同步必返 `Map`**：非 `Map` 被静默吞为空 `{}`；`null` 得 `null`。
- **流式（`SupportStream='Y'`）忽略返回值**：靠 `sink.next(encodeFrame(...))` 推帧，异常自动发 `error` 帧并关流。
- **必填自行判空**：`IsRequire='Y'` 仅检 `containsKey`，`null`/`""` 仍会放行。
- **BS 无默认事务**：多表写库显式开 `JpaTransactionManager`；`/api/bs` 强校验 `IsOpen='Y'`，内部 `ActionUtil` 与 `test_bs_action` 绕过。

## 3. 四大高频平台 API

1. **`MapHanderByName`**（缺 `l`，`cn.com.tranzvision.oasis.common.basecode.entity.MapHanderByName`）：
   - `searchObjById(be, flds, id, ds)` / `searchObjByCondition(be, flds, ds, cond)`
   - `searchListByCondition(be, flds, sort, ds, cond[, pageNo, pageSize])` -> `["root": List, "total": Int]`
   - `searchCount(be, ds, cond)` / `insertEntity(be, data)` / `batchInsertList(be, list)`
   - `updateEntityById(be, id, ds, data)`（乐观锁带 `"ModificationNumber-value"`）
   - `updateEntityByIdList(be, ds, idList, data)`（`idList` 非空，免版本号局部更新）
   - `deleteEntityById(be, id, ds)` / `deleteEntityByCondition(be, ds, cond)`
   - 写字段带 `-value`；条件成对 `"F-value"` + `"F-operator": OperatorTypeEnum.EQ.operator()`（`EQ`/`NOT_EQ`/`GT`/`GE`/`LT`/`LE`/`LIKE`/`IN`/`NULL`/`NOT_NULL`）。
2. **`ActionUtil`**（`cn.com.tranzvision.oasis.common.code.ActionUtil`）：
   - `callBusAction(actionCode, bsName, Map)`（`actionCode` 在前，`bsName` 在后，绕过 `IS_OPEN`）
   - `callBusAction(actionCode, bsName, String... params)`
   - `callBEAction(actionCode, beName, OutFunParmBean)`（仅 `Custom`，禁 `Hook`）
3. **`SpringApplicationContext` + 事务**：
   - `SpringApplicationContext.getBean(Class<T>)` / `getBean(name, Class<T>)`（`cn.com.tranzvision.oasis.util.SpringApplicationContext`）
   - `JpaTransactionManager` + `DefaultTransactionDefinition(PROPAGATION_REQUIRED)` -> `getTransaction` / `commit` / `rollback`。
4. **`FrameException` / `BaseErrorCode`**：
   - `throw new FrameException(BaseErrorCode.PARAM_ERROR.getCode(), "提示")`（透传前端；其余异常兜底 `SYSTEM_EXCEPTION`）
   - `BaseErrorCode`（`cn.com.tranzvision.oasis.common.basecode.util.BaseErrorCode`）：`PARAM_ERROR("1111")`、`REQUIRE_PARAM_NOT_EXISTENT("1108")`、`PARAM_TYPE_ERROR("1109")`、`DATA_IRREGULARITY("1104")`、`THE_DATA_DOES_NOT_EXIST("1206")`、`NO_DATA("1204")`、`SYSTEM_EXCEPTION("2000")`。

## 4. 五段精简范例

### 查 BE 列表
```groovy
import cn.com.tranzvision.oasis.common.basecode.entity.MapHanderByName
import cn.com.tranzvision.oasis.common.basecode.util.OperatorTypeEnum
import cn.com.tranzvision.oasis.util.SpringApplicationContext

MapHanderByName mh = SpringApplicationContext.getBean(MapHanderByName.class)
def cond = ["Status-value": "Active", "Status-operator": OperatorTypeEnum.EQ.operator()]
return mh.searchListByCondition("UnitPickerConfig", "Id,BeName,LabelField", ["Created": "DESC"], null, cond, 1, 20)
```

### 多表写入 + JPA 事务
```groovy
import cn.com.tranzvision.oasis.common.basecode.entity.MapHanderByName
import cn.com.tranzvision.oasis.common.basecode.util.BaseErrorCode
import cn.com.tranzvision.oasis.exception.FrameException
import cn.com.tranzvision.oasis.util.SpringApplicationContext
import org.springframework.orm.jpa.JpaTransactionManager
import org.springframework.transaction.TransactionDefinition
import org.springframework.transaction.TransactionStatus
import org.springframework.transaction.support.DefaultTransactionDefinition

MapHanderByName mh = SpringApplicationContext.getBean(MapHanderByName.class)
JpaTransactionManager tx = SpringApplicationContext.getBean(JpaTransactionManager.class)
TransactionStatus st = tx.getTransaction(new DefaultTransactionDefinition(TransactionDefinition.PROPAGATION_REQUIRED))
try {
    def addr = mh.insertEntity("TZAddress", ["City-value": paramMap?.city, "Address-value": paramMap?.address])
    mh.insertEntity("TZUnitAddress", ["UnitId-value": paramMap?.unitId, "AddressId-value": addr.Id])
    tx.commit(st); return [ok: true, addressId: addr.Id]
} catch (FrameException e) { tx.rollback(st); throw e }
catch (Exception e) { tx.rollback(st); throw new FrameException(BaseErrorCode.SYSTEM_EXCEPTION.getCode(), e.getMessage()) }
```

### 跨 BS / BE 互调
```groovy
import cn.com.tranzvision.oasis.common.basecode.structure.OutFunParmBean
import cn.com.tranzvision.oasis.common.code.ActionUtil
import cn.com.tranzvision.oasis.util.SpringApplicationContext
import cn.hutool.json.JSONUtil

ActionUtil au = SpringApplicationContext.getBean(ActionUtil.class)
def beRes = au.callBEAction("getCreatedById", "TZCustomer", OutFunParmBean.builder().strParams(JSONUtil.toJsonStr(paramMap ?: [:])).build())
def bsRes = au.callBusAction("noOpenAction", "TestService", paramMap ?: [:])
return [beResult: beRes, bsResult: bsRes]
```

### 参数判空抛异常
```groovy
import cn.com.tranzvision.oasis.common.basecode.util.BaseErrorCode
import cn.com.tranzvision.oasis.exception.FrameException
import org.apache.commons.lang3.StringUtils

String code = paramMap?.eventCode as String
if (StringUtils.isBlank(code)) throw new FrameException(BaseErrorCode.PARAM_ERROR.getCode(), "eventCode 不能为空")
return [ok: true, eventCode: code, operator: user?.getUsername()]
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
2. **`save_bs_action`**：幂等建/更 `BusService`、`DynamicCodeArtifact`（`GROOVY`）、`BusAction`（`script`，更新不传 `ActionCode-value`）及 `BusActionParam`，自动补刀刷新 `BsAction:info` 缓存。**注意：同一动作内 `input` 与 `output` 不可使用相同 `paramName`（数据库 `TZ_BUSACTION_PARAM` 存在 `(ACTION_ID, PARAM_NAME)` 唯一约束）。**
3. **`test_bs_action`**：调 `/api/com/bus/{bsName}/action-execute/{actionCode}`（绕过 `IsOpen`）验证白名单、编译与返回值。**注意：服务端真实执行（非干跑），写库脚本务必用测试入参或先征求用户确认。**
