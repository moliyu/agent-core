# Oasis BS Groovy 专属契约与范例模板

## BS 专属契约要点

- 同步模式（`SupportStream='N'`）必返 `Map`：非 `Map` 返回值会被静默吞为空 `{}`，`null` 得 `null`。若用 `ApiResponse`（`cn.com.tranzvision.oasis.base.dto.ApiResponse`）封装，须通过 `JSONUtil.parseObj(resp).toBean(Map.class)` 转为 `Map` 返回。
- 流式模式（`SupportStream='Y'`）忽略返回值：通过注入变量 `sink`（`FluxSink`）、`streamTypeKey`（`String`）、`encodeFrame`（`GroovyEncodeFrame`）推帧，如 `sink.next(encodeFrame("content", [...]))`、`sink.isCancelled()`、`sink.complete()`；异常自动发 `error` 帧并关流，切勿直接操作 `httpServletResponse` 输出流。
- 必填参数自行判空：`IsRequire='Y'` 仅检 `containsKey`，`null` 与 `""` 仍会放行。
- 无默认事务与私有子步骤编排：多表写库须显式开 `JpaTransactionManager`；`/api/bs` 强校验 `IsOpen='Y'`，复杂流程可拆为「1 个 `IS_OPEN='Y'` 主入口 + 多个 `IS_OPEN='N'` 同服务私有子步骤」，主入口经 `ActionUtil.callBusAction` 编排调用（绕过 `IS_OPEN` 并自动加入外层 JPA 事务）。

---

## 模板 1：列表查询 + 值列表翻译 + 平台日志 + 完整用户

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

## 模板 2：多表写入 + JPA 事务 + i18n 异常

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

## 模板 3：私有子步骤编排（主 `IS_OPEN='Y'` 调子 `IS_OPEN='N'`）+ 乐观锁更新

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

## 模板 4：集成中心外部调用 + 多租户 + `ApiResponse -> Map`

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

## 模板 5：SSE 流式推帧（`SupportStream='Y'`）

```groovy
String prompt = (paramMap?.prompt ?: "") as String
if (StringUtils.isBlank(prompt)) { sink.next(encodeFrame("error", [errorMsg: "prompt 不能为空"])); sink.complete(); return }
if (!sink.isCancelled()) sink.next(encodeFrame("content", [text: "处理中：" + prompt]))
sink.next(encodeFrame("finished", [:])); sink.complete()
```
