# Oasis BE Groovy（Hook / Other）契约红线与范例模板

## 1. 平台 25 个合法 `BE Hook` 全表（`BE_HOOK_FUNCTION`）

| 序号 | `ACTION_CODE` | 阶段 | 触发操作 | 默认事务包裹 |
| ---: | :--- | :--- | :--- | :--- |
| 1 | `beforeInsertEntity` | 前置 | 单条新增（`ADDOBJ`） | 是（强制开启） |
| 2 | `afterInsertEntity` | 后置 | 单条新增（`ADDOBJ`） | 是（强制开启） |
| 3 | `beforeInsertEntityList` | 前置 | 批量新增（`BATCHADDLIST`） | 是（强制开启） |
| 4 | `afterInsertEntityList` | 后置 | 批量新增（`BATCHADDLIST`） | 是（强制开启） |
| 5 | `beforeUpdateEntity` | 前置 | 按 ID 更新（`UPDATEOBJ`） | 是（强制开启） |
| 6 | `afterUpdateEntity` | 后置 | 按 ID 更新（`UPDATEOBJ`） | 是（强制开启） |
| 7 | `beforeBatchUpdateEntityList` | 前置 | 批量更新（`BATCHUPDATELIST`） | 是（强制开启） |
| 8 | `afterBatchUpdateEntityList` | 后置 | 批量更新（`BATCHUPDATELIST`） | 是（强制开启） |
| 9 | `beforeUpdateEntityByCondition` | 前置 | 按条件更新（`UPDATEOBJBYCONDITION`） | 按 `isTransactional()`（HTTP 为是） |
| 10 | `afterUpdateEntityByCondition` | 后置 | 按条件更新（`UPDATEOBJBYCONDITION`） | 按 `isTransactional()`（HTTP 为是） |
| 11 | `beforeDeleteEntity` | 前置 | 按 ID 删除（`DELETEOBJ`） | 按 `isTransactional()`（HTTP 为是） |
| 12 | `afterDeleteEntity` | 后置 | 按 ID 删除（`DELETEOBJ`） | 按 `isTransactional()`（HTTP 为是） |
| 13 | `beforeBatchDeleteEntity` | 前置 | 批量删除（`BATCHDELETEOBJ`） | 按 `isTransactional()`（HTTP 为是） |
| 14 | `afterBatchDeleteEntity` | 后置 | 批量删除（`BATCHDELETEOBJ`） | 按 `isTransactional()`（HTTP 为是） |
| 15 | `beforeDeleteEntityByCondition` | 前置 | 按条件删除（`DELETEOBJBYCONDITION`） | 按 `isTransactional()`（HTTP 为是） |
| 16 | `afterDeleteEntityByCondition` | 后置 | 按条件删除（`DELETEOBJBYCONDITION`） | 按 `isTransactional()`（HTTP 为是） |
| 17 | `beforeInterBinding` | 前置 | 中间表绑定（`INTERBINDING`） | 按 `isTransactional()`（HTTP 为是） |
| 18 | `afterInterBinding` | 后置 | 中间表绑定（`INTERBINDING`） | 按 `isTransactional()`（HTTP 为是） |
| 19 | `beforeUnInterBinding` | 前置 | 中间表解绑（`INTERUNBINDING`） | 按 `isTransactional()`（HTTP 为是） |
| 20 | `afterUnInterBinding` | 后置 | 中间表解绑（`INTERUNBINDING`） | 按 `isTransactional()`（HTTP 为是） |
| 21 | `beforeTransition` | 前置 | 状态机转换（`TRANSITION`） | 否（视状态机服务而定） |
| 22 | `afterTransition` | 后置 | 状态机转换（`TRANSITION`） | 否 |
| 23 | `afterSearchEntityObj` | 后置 | 按 ID 查询（`SEARCHOBJ`） | 否（只读查询） |
| 24 | `afterSearchEntityObjByCondition` | 后置 | 按条件查单条（`SEARCHOBJBYCONDITION`） | 否（只读查询） |
| 25 | `afterSearchEntityList` | 后置 | 查询列表（`SEARCHLIST`） | 否（只读查询） |

## 2. 注入变量、事务与 `setAfterRsMap` 红线

- `after*` 必写 `setAfterRsMap`：一旦挂载 `after*` Groovy 钩子，框架不会自动回填 `afterRsMap`。若漏写 `intFunParmBean.setAfterRsMap(intFunParmBean.getRunRsMap())`（或修改后的 Map），整个 CRUD / 查询接口返回值会变成 `null`。
- 注入变量区分（严禁混用）：
  - `BE Hook`：`beBean`（`TzBeBean`）与 `intFunParmBean`（`IntFunParmBean`：常用 `getBeId()`、`getInsertedRecordId()`、`getParentBeId()`、`getFieldNameList()`、`getFieldDataList()`、`getStrParams()`、`getRunRsMap()`、`setAfterRsMap(Map)`、`getUser()`），无 `paramMap` 与 `outFunParmBean`。
  - `BE Other`：`beBean` 与 `outFunParmBean`（`OutFunParmBean`：常用 `getStrParams()`、`getBeId()`、`getParentBeId()`、`getBmName()`、`getUser()`），无 `intFunParmBean` 与 `paramMap`。
  - `parentBeId` 不是顶层绑定变量，须通过 `intFunParmBean.getParentBeId()` 或 `outFunParmBean.getParentBeId()` 读取。
- 事务边界：
  - `BE Hook` 的写操作（新增/更新/删除）默认与 SQL 执行包裹在同一 JPA 事务内，抛 `FrameException` 自动回滚并透传前端，无需再嵌套事务。
  - `BE Other` 框架层无默认事务，凡含写库或状态变更的 `BE Other` 脚本必须显式通过 `JpaTransactionManager` 开启、提交与异常回滚事务。
- 改写字段与阻断保存：在 `beforeInsertEntity` / `beforeUpdateEntity` 中成对修改 `intFunParmBean.getFieldNameList()` 与 `getFieldDataList()`；阻断保存直接 `throw new FrameException(...)`。

---

## 模板 1：`beforeInsertEntity` Hook（唯一性校验 + 自动单号 + 默认字段填充）

```groovy
import cn.com.tranzvision.oasis.common.basecode.entity.MapHanderByName
import cn.com.tranzvision.oasis.common.basecode.util.BaseErrorCode
import cn.com.tranzvision.oasis.common.basecode.util.GetSeqNum
import cn.com.tranzvision.oasis.common.basecode.util.OperatorTypeEnum
import cn.com.tranzvision.oasis.common.baseconf.entity.seqnum.SeqNum
import cn.com.tranzvision.oasis.common.i18n.util.MessageUtil
import cn.com.tranzvision.oasis.common.security.TzUser
import cn.com.tranzvision.oasis.exception.FrameException
import cn.com.tranzvision.oasis.util.JacksonUtil
import cn.com.tranzvision.oasis.util.SpringApplicationContext
import org.apache.commons.lang3.StringUtils

MapHanderByName mh = SpringApplicationContext.getBean(MapHanderByName.class)
GetSeqNum seqGen = SpringApplicationContext.getBean(GetSeqNum.class)
TzUser curUser = intFunParmBean.getUser()

JacksonUtil ju = new JacksonUtil(intFunParmBean.getStrParams())
Map<String, Object> dataMap = ju.getMap("data") ?: [:]
String name = StringUtils.trimToNull(mh.stringValueOf(dataMap.get("Name-value")))
if (name == null) {
    throw new FrameException(BaseErrorCode.PARAM_ERROR.getCode(), MessageUtil.getMessage("DemoPlan.NameRequired"))
}

// 1. 唯一性校验（抛 FrameException 自动阻断保存并回滚）
int dup = mh.searchCount("DemoPlan", null, [
    "Name-value"   : name,
    "Name-operator": OperatorTypeEnum.EQ.operator()
])
if (dup > 0) {
    throw new FrameException(BaseErrorCode.FAILED_TO_ADD_DATA.getCode(), MessageUtil.getMessage("DemoPlan.NameDuplicate"))
}

// 2. 生成单号并补填字段（直接操作 fieldNameList / fieldDataList）
List<String> names = intFunParmBean.getFieldNameList()
List<String> values = intFunParmBean.getFieldDataList()
SeqNum seq = seqGen.getSeqNum("O_DEMO_PLAN", "PLAN_CODE", 1, 6, true)
String planCode = "PLAN-" + new Date().format("yyyy") + "-" + seq.getNumStr()

setOrAddField(names, values, "PlanCode", planCode)
if (curUser?.getTenantId()) {
    setOrAddField(names, values, "TenantId", curUser.getTenantId())
}

static void setOrAddField(List<String> names, List<String> values, String field, String val) {
    int idx = names.indexOf(field)
    if (idx >= 0) {
        values.set(idx, val)
    } else {
        names.add(field)
        values.add(val)
    }
}
```

## 模板 2：`afterUpdateEntity` Hook（状态变更联动 + 写审计日志 + 必写 `setAfterRsMap`）

```groovy
import cn.com.tranzvision.oasis.common.basecode.entity.MapHanderByName
import cn.com.tranzvision.oasis.common.baseconf.log.factory.LoggerFactory
import cn.com.tranzvision.oasis.util.JacksonUtil
import cn.com.tranzvision.oasis.util.SpringApplicationContext
import org.apache.commons.lang3.StringUtils
import org.slf4j.Logger

Logger log = LoggerFactory.getLogger()
MapHanderByName mh = SpringApplicationContext.getBean(MapHanderByName.class)

// 关键：after* 钩子必须显式设置 afterRsMap，否则框架返回 null
intFunParmBean.setAfterRsMap(intFunParmBean.getRunRsMap())

String recordId = StringUtils.trimToNull(intFunParmBean.getBeId())
if (recordId == null) {
    return
}

Map<String, Object> dataMap = new JacksonUtil(intFunParmBean.getStrParams()).getMap("data") ?: [:]
String publishStatus = StringUtils.trimToNull(mh.stringValueOf(dataMap.get("PublishStatus-value")))
if (publishStatus != null) {
    // 已在 BE UPDATEOBJ 同一事务内，无需另开事务
    mh.insertEntity("DemoPublishLog", [
        "PlanId-value"    : recordId,
        "ActionType-value": publishStatus == "Y" ? "PUBLISH" : "UNPUBLISH",
        "ActionBy-value"  : intFunParmBean.getUser()?.getId(),
        "ActionTime-value": new Date().format("yyyy-MM-dd HH:mm:ss")
    ])
    log.info("已记录发布变更日志 planId={}, status={}", recordId, publishStatus)
}
```

## 模板 3：`beforeDeleteEntity` Hook（状态禁删校验 + 级联清理子表）

```groovy
import cn.com.tranzvision.oasis.common.basecode.entity.MapHanderByName
import cn.com.tranzvision.oasis.common.basecode.util.BaseErrorCode
import cn.com.tranzvision.oasis.common.basecode.util.OperatorTypeEnum
import cn.com.tranzvision.oasis.common.i18n.util.MessageUtil
import cn.com.tranzvision.oasis.exception.FrameException
import cn.com.tranzvision.oasis.util.SpringApplicationContext
import org.apache.commons.lang3.StringUtils

MapHanderByName mh = SpringApplicationContext.getBean(MapHanderByName.class)
String beId = StringUtils.trimToNull(intFunParmBean.getBeId())
if (beId == null) {
    return
}

Map<String, Object> cur = mh.searchObjById("DemoPlan", "Id,Status", beId, null)
if (mh.stringValueOf(cur?.get("Status")) == "Active") {
    throw new FrameException(BaseErrorCode.FAILED_TO_DELETE_DATA.getCode(), MessageUtil.getMessage("DemoPlan.ActiveNotAllowDelete"))
}

// 级联清理关联子表（与主删除共享 BE 事务）
mh.deleteEntityByCondition("DemoPlanItem", null, [
    "PlanId-value"   : beId,
    "PlanId-operator": OperatorTypeEnum.EQ.operator()
])
```

## 模板 4：`BE Other` 自定义动作（`outFunParmBean` 解析 + 显式 JPA 事务 + 标准 `Map` 返回）

```groovy
import cn.com.tranzvision.oasis.common.basecode.entity.MapHanderByName
import cn.com.tranzvision.oasis.common.basecode.util.BaseErrorCode
import cn.com.tranzvision.oasis.common.baseconf.log.factory.LoggerFactory
import cn.com.tranzvision.oasis.common.security.TzUser
import cn.com.tranzvision.oasis.exception.FrameException
import cn.com.tranzvision.oasis.util.SpringApplicationContext
import cn.hutool.json.JSONObject
import cn.hutool.json.JSONUtil
import org.apache.commons.lang3.StringUtils
import org.slf4j.Logger
import org.springframework.orm.jpa.JpaTransactionManager
import org.springframework.transaction.TransactionDefinition
import org.springframework.transaction.TransactionStatus
import org.springframework.transaction.support.DefaultTransactionDefinition

Logger log = LoggerFactory.getLogger()
MapHanderByName mh = SpringApplicationContext.getBean(MapHanderByName.class)
JpaTransactionManager txMgr = SpringApplicationContext.getBean(JpaTransactionManager.class)

String raw = outFunParmBean.getStrParams()
JSONObject req = StringUtils.isBlank(raw) ? new JSONObject() : JSONUtil.parseObj(raw)
String orderId = StringUtils.trimToNull(req.getStr("Id"))
String reason = StringUtils.trimToEmpty(req.getStr("reason"))
TzUser curUser = outFunParmBean.getUser()

if (orderId == null) {
    throw new FrameException(BaseErrorCode.PARAM_ERROR, "Id 不能为空")
}

// BE Other 无默认事务，写库操作须显式开启 JpaTransactionManager
DefaultTransactionDefinition txDef = new DefaultTransactionDefinition(TransactionDefinition.PROPAGATION_REQUIRED)
txDef.setName("cancelDemoOrder")
TransactionStatus txStatus = txMgr.getTransaction(txDef)
try {
    Map<String, Object> order = mh.searchObjById("DemoOrder", "Id,Status,ModificationNumber", orderId, null)
    if (order == null || order.isEmpty()) {
        throw new FrameException(BaseErrorCode.THE_DATA_DOES_NOT_EXIST, "订单不存在")
    }
    mh.updateEntityById("DemoOrder", orderId, null, [
        "Status-value"            : "Cancelled",
        "CancelReason-value"      : reason,
        "ModificationNumber-value": order.get("ModificationNumber")
    ])
    mh.insertEntity("DemoOrderLog", [
        "OrderId-value" : orderId,
        "Action-value"  : "CANCEL",
        "Operator-value": curUser?.getId()
    ])
    txMgr.commit(txStatus)
    log.info("取消订单成功 orderId={}", orderId)
    return [ok: true, orderId: orderId, status: "Cancelled"]
} catch (FrameException e) {
    txMgr.rollback(txStatus)
    throw e
} catch (Exception e) {
    txMgr.rollback(txStatus)
    log.error("取消订单失败 orderId={}", orderId, e)
    throw new FrameException(BaseErrorCode.SYSTEM_EXCEPTION, e.getMessage())
}
```
