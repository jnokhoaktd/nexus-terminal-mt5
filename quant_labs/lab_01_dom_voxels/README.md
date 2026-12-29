# Lab 01 — 3D Orderbook / Liquidity Voxels (`XAUUSD` / `NQ` M1)

## Mục tiêu
Xây dựng lưới voxel thanh khoản 3 chiều (`Giá × Thời gian × Khối lượng`) và tín hiệu **Causal Liquidity Absorption** để trực quan hóa vùng hấp thụ Bid/Buy (cam-đồng) đối lập vùng Ask/Sell (xanh-tím) trên khung M1.

## Việc bạn cần tự code (`# TODO(KHOA)`)
Mở [core.py](./core.py) và hoàn thiện 2 hàm bằng NumPy:
1. `build_liquidity_voxel_grid(...)`: Bảo toàn tổng khối lượng mỗi nến (`bid + ask == volume`), không âm.
2. `compute_causal_absorption_signal(...)`: Tính signed delta $\delta_t$, rolling Z-score cửa sổ quá khứ $W$ (**cấm nhìn nến tương lai $t+1$**), nén qua $\tanh(z_t / 2)$.

## Quy trình chấm điểm & Render 3D (0-Token)
```bash
# 1. Chấm toán học + Zero Look-Ahead Bias + Out-of-Sample trên dữ liệu thật
python -m scripts.verify_mt5_lab --lab lab_01_dom_voxels

# 2. Chỉ mở khóa render 3D sau khi state/mt5_lab_status.json báo PASSED
python -m scripts.render_quant_scene --lab lab_01_dom_voxels
```
