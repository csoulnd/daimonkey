---
name: ops-agent
description: 站内问答权限边界与退役功能回归
---

# 站内助手只读问答

网页只接受公开站内检索和本人问答会话管理。不得把会话、问题或网页文本传给进程、工具、URL 抓取器或后台工作流。只允许从发布索引定位公开章节和固定频道。历史工具会话保留且只读，工具事件不参与回答。内部摘要构建独立于问答；不启用旧版 RPC、审批及运维接口。

在独立工作树执行 python -m unittest tests.test_assistant_auth tests.test_assistant_core tests.test_piagent tests.test_ops_agent。用合成账号确认旧接口拒绝、会话隔离、公开出处、未知问题及越界请求。不要用实际账号或私人资料测试。

周报优先核对显式 ISO 年周，其次“最新”，再取公开页面归档。使用 tests.test_local_answers 和 tests.test_assistant_auth 验证归档日期、跨年、缺期和本人会话。周期结束不保证收录齐全。
