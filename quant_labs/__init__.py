"""Offline Quant Research Labs for Nexus Terminal MT5.

Strictly separated from live MT5 order execution. Models/parameters may only be exported
to ONNX inference after passing `scripts/verify_mt5_lab.py` and founder Defense Gate.
"""

LAB_IDS = (
    "lab_01_dom_voxels",
    "lab_02_tail_copula",
    "lab_03_sobol_stress",
    "lab_04_market_impact",
    "lab_05_regime_slices",
    "lab_06_orderbook_pde",
)
