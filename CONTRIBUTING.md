# 参与 ECHO HOT

欢迎在本仓库的 Issues 反馈问题或提出场景。请附版本、预期结果和可复现的最小样例。安全问题遵循 [SECURITY.md](SECURITY.md)。

1. 从 main 建立分支。改动保持在一个明确的目标内，说明用户会看到的变化和升级影响。
2. 涉及平台规则时写明原始出处、适用范围与日期。测试使用虚构或有权分发的样本。不要提交个人订阅、真实回执、密钥或运行目录。
3. 按 [README](README.md) 在隔离测试库检查。改动授权逻辑时同时验证允许和拒绝的入口。改动网页时在手机和电脑宽度复查。
4. 提交到本仓库，在说明中列出运行过的检查和未覆盖的情况。

For bug reports, include a minimal reproducible example with synthetic data. Run the checks in [README](README.md) against a disposable database. Explain which behavior changed, how you verified it, and any migration requirements. Use [private reporting](SECURITY.md) for security concerns.
