# 工具清单升级对照示例

本目录提供两个独立的 stdio MCP 服务，用来演示升级前后工具清单的变化。它们只返回 `tools/list` 清单，不提供工具调用处理器；对照过程只读取工具定义，不会执行工具。

在工作台的连接配置中，命令填写 `node`，参数分别填写 `examples/tool-catalog-diff/v1-server.mjs` 或 `examples/tool-catalog-diff/v2-server.mjs`，工作目录选择仓库根目录。连接第一版后保存快照，再切换到第二版并重新连接，在工具列表中打开清单对照。

示例变化包括：`list_categories` 和 `legacy_export` 被移除，`get_record` 和 `export_records` 被新增；`search_records` 的 `category` 改名为 `categoryId`（按名称表现为删除旧参数并新增参数），`limit` 与 `includeArchived` 变为必填，`workspace` 成为新增必填参数，`region` 从字符串改为字符串数组。
