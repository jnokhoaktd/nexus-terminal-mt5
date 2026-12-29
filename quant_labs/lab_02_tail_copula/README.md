# Lab 02 — Student-t Copula Tail Dependence Surface (`XAUUSD × NQ × DXY`)

## Mục tiêu
Đo xác suất sụp đổ/bùng nổ đồng thời ở 2 đuôi phân phối ($\lambda_U, \lambda_L$) giữa Vàng (`XAUUSD`), Nasdaq (`NQ`), và Đô la Mỹ (`DXY`) trên khung H1/H4 — đặc biệt khi ra tin vĩ mô (CPI, FOMC, NFP).

## Việc bạn cần tự code (`# TODO(KHOA)`)
Mở [core.py](./core.py) và hoàn thiện 4 hàm bằng NumPy + SciPy:
1. `pseudo_observations(returns)` → chuẩn hóa hạng $u_{t,j} = \text{rank}(r_{t,j}) / (T + 1)$.
2. `student_t_tail_dependence(rho, nu)` → công thức giải tích $\lambda = 2 \, t_{\nu+1}\!\left(-\sqrt{(\nu+1)(1-\rho)/(1+\rho)}\right)$.
3. `student_t_copula_density_grid(rho, nu, grid_size)` → mặt mật độ 3D $c_{\nu,\rho}(u, v)$ làm nổi bật 2 đỉnh đuôi rủi ro.
4. `causal_tail_risk_score(returns_a, returns_b, window, nu)` → chỉ số rủi ro đuôi trượt **tuyệt đối không rò rỉ tương lai**.

## Kiểm định & Render 3D
```bash
python -m scripts.verify_mt5_lab --lab lab_02_tail_copula
python -m scripts.render_quant_scene --lab lab_02_tail_copula
```
