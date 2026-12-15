"""Predict the tide at a port from its harmonic constants.

Read by main.tex with \\lstinputlisting: a project file that the engine
reads line by line, but as a listing, not as TeX.
"""

import math
from dataclasses import dataclass


@dataclass
class Constituent:
    name: str
    speed: float      # degrees per hour
    amplitude: float  # metres
    phase: float      # degrees


def height(t_hours: float, mean: float, terms: list[Constituent]) -> float:
    """The height of the water t_hours after the epoch."""
    h = mean
    for c in terms:
        h += c.amplitude * math.cos(math.radians(c.speed * t_hours - c.phase))
    return h


def high_waters(mean, terms, start, end, step=0.1):
    """Times of local maxima of the predicted height, by sampling."""
    t, previous, rising = start, height(start, mean, terms), True
    while t < end:
        t += step
        h = height(t, mean, terms)
        if rising and h < previous:
            yield t - step, previous
        rising = h >= previous
        previous = h


if __name__ == "__main__":
    port = [
        Constituent("M2", 28.984, 1.20, 34.0),
        Constituent("S2", 30.000, 0.45, 63.0),
        Constituent("K1", 15.041, 0.08, 120.0),
    ]
    for when, level in high_waters(3.1, port, 0.0, 48.0):
        print(f"{when:6.1f} h  {level:5.2f} m")
