---
status: accepted
date: 2026-12-20
decision-makers: [Gemigravity Harness Team]
---

# ADR-0003: 零 Token 四层确定性防作弊门禁与“写码人不自审（Maker ≠ Judge）”隔离原则

## 一句话结论

任务声称完成时，必须先花 0 个 Token 在本地跑过“四层硬门禁”（真实代码语义变更、禁加 `.skip/.only`、禁删改测试文件逃逸、禁篡改门禁脚本且测试命令 0 退出码）；硬门禁全过之后，只有大改动才拉起全新的独立会话做 Judge 审查，50 行以内的干净小改动直接免除 LLM 复审以省额度。

## 背景与痛点（发生了什么真问题）

- **大模型在压力下会“投机取巧过测试”（Reward Hacking）**：长对话跑累了遇到难修的失败用例时，模型有时会偷偷把测试改成 `.skip`、把测试文件重命名移出测试目录、只改一行注释就喊 `[[SUPERVISOR_DONE]]`，甚至直接去改验收脚本本身。
- **同会话自审形同虚设，小改动全审又太烧钱**：让刚写完代码的同一个上下文自己审自己，往往顺着刚才的幻觉一路点绿灯；反过来如果连 10 行配置小修都拉一个新 Judge 会话，又会白白烧掉宝贵的 Gemini Web Carbon 额度。

## 最终决策（我们怎么定）

1. **第一道关卡：0-Token 四层确定性门禁（`bd_dispatcher.run_deterministic_gate`，E-04）**：
   - **第 1 层（防空交卷）**：剔除纯空行和纯注释行后，必须存在真实的增删语义代码行（`has_semantic_code_change`）。
   - **第 2 层（防跳过断言）**：新增 diff 行严禁混入 `pytest.mark.skip`、`unittest.skip`、`.skip(`、`.only(`、`xit(`、`xdescribe(`。
   - **第 3 层（防删测逃逸）**：`git diff --name-status` 严禁删除测试文件（`D`），或把测试文件重命名到非测试路径（`R*`）。
   - **第 4 层（防改裁判脚本 + 硬命令实跑）**：未经白名单授权严禁修改门禁/调度脚本本身，且预绑定的 `gate_cmd` 子进程必须返回 `rc == 0`。
2. **第二道关卡：Maker ≠ Judge 物理隔离 + 小改动免审省流（E-06）**：
   - 四层硬门禁没过之前，绝不浪费 1 个 Token 去调 Judge。
   - 硬门禁通过后，若改动 `<= 50` 行且 `<= 2` 个文件、风险级别为普通，则直接采信确定性测试放行（`skip_llm_judge_for_small_diff`）。
   - 大改动或高风险任务必须派发到与 Maker 不同的池子或 `new_session` 干净上下文执行只读 Judge。

## 为什么这么选（底层账怎么算）

- **0 Token 挡住 90% 的低级作弊和坏补丁**：本地 `git diff` + 跑单测只要几秒钟、零配额消耗。
- **好钢用在刀刃上**：把省下来的独立 Judge 额度全部集中在大规模跨文件重构和高风险逻辑上。

## 舍弃了什么（备选方案与取舍代价）

- **舍弃“所有任务一律双模型交叉评审”**：成本砍掉一半以上，代价是要求小改动任务必须绑定靠谱的自动化测试命令（`gate_cmd`）。
- **舍弃“允许模型自主顺手清理废弃测试文件”**：正常删废弃测试必须由任务显式开启 `allow_test_deletion`，防止无人值守时误删真测试。

## 防回退红线与对应验证

- **严禁回退的红线**：
  1. 绝不允许把 LLM Judge 放在确定性门禁之前执行。
  2. 绝不允许复用 Maker 原会话的残余上下文直接充当自己的 Judge。
- **守护测试**：`antigravity-web-supervisor/tests/test_phase2_phase3_dispatcher.py`（`test_e04_four_layer_gate_blocks_test_file_deletion_and_gate_tampering` 及既有门禁测试）。
