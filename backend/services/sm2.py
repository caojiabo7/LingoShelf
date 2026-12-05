"""SM-2 间隔重复记忆算法（支持四档学习反馈：1忘记 / 2困难 / 3良好 / 4轻松）。"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone


@dataclass
class SM2Result:
    repetitions: int
    interval_days: int
    ease_factor: float
    next_review_at: str


# 将前端四档按钮映射到 SM-2 的 0-5 质量分
RATING_TO_QUALITY = {
    1: 1,  # 忘记 Again
    2: 3,  # 困难 Hard
    3: 4,  # 良好 Good
    4: 5,  # 轻松 Easy
}


def compute_sm2(
    rating: int,
    repetitions: int,
    interval_days: int,
    ease_factor: float,
    now: datetime | None = None,
) -> SM2Result:
    """根据用户评分计算下一次复习时间与记忆参数。"""
    if rating not in RATING_TO_QUALITY:
        raise ValueError("rating 必须为 1(忘记)、2(困难)、3(良好) 或 4(轻松)")

    quality = RATING_TO_QUALITY[rating]
    current_time = now or datetime.now(timezone.utc)
    ef = max(1.3, float(ease_factor or 2.5))

    if quality < 3:
        new_reps = 0
        new_interval = 1
        # 忘记后 10 分钟后可再次复习（或次日队列优先）
        next_dt = current_time + timedelta(minutes=10)
    else:
        if repetitions <= 0:
            new_interval = 1 if rating != 4 else 3
        elif repetitions == 1:
            new_interval = 4 if rating == 2 else (6 if rating == 3 else 8)
        else:
            factor = ef * (0.85 if rating == 2 else (1.15 if rating == 4 else 1.0))
            new_interval = max(1, round(interval_days * factor))

        new_reps = repetitions + 1
        next_dt = current_time + timedelta(days=new_interval)

    # 更新 Ease Factor
    ef = ef + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02))
    ef = round(max(1.3, ef), 2)

    return SM2Result(
        repetitions=new_reps,
        interval_days=new_interval,
        ease_factor=ef,
        next_review_at=next_dt.strftime("%Y-%m-%d %H:%M:%S"),
    )
