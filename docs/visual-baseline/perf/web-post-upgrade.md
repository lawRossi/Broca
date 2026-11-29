# 升级后 Web Vitals 代理采样（自动生成，非 Lighthouse）

来源：离线 harness + Chromium Performance API，3 次加载；FCP/LCP/CLS/DOMContentLoaded。
**不是 Lighthouse 分数，也不是升级前基线**；本项目不设 Lighthouse 分数门禁（见 `acceptance-matrix.md` D7）。

| run | FCP ms | LCP ms | CLS | DOMContentLoaded ms | resources |
|---:|---:|---:|---:|---:|---:|
| 1 | 52.0 | 52.0 | 0.0000 | 37.3 | 98 |
| 2 | 28.0 | 28.0 | 0.0000 | 24.9 | 98 |
| 3 | 28.0 | 28.0 | 0.0000 | 24.4 | 98 |
