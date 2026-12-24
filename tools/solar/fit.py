"""Turns JPL's positions into something small enough for a web page, and measures what that costs.

Two forms, both checked against the positions they were made from:

* `chebyshev`: the span is cut into pieces, each a Chebyshev polynomial per axis (the form JPL uses for
  its own ephemerides). Good for anything that moves slowly or irregularly.
* `ellipse`: one precessing ellipse for the whole span, for moons that go round hundreds of times. Its
  twelve numbers are fitted to JPL's positions, not taken from a table of mean elements.
"""
import math

import numpy as np
from scipy.optimize import least_squares

TAU = 2 * math.pi


# ---- Chebyshev pieces ----

def chebyshev(t, xyz, tol, max_degree=17, accept_jumps=False):
    """Pieces [[t0, t1, quantum, [x ints], [y ints], [z ints]]] that reproduce xyz(t) to `tol` (per point).

    `tol` is a number, or an array with one value per sample. t must be increasing. Spacecraft tracks are
    stitched together from separate solutions and can jump by some kilometres at a seam, which no curve
    follows: with `accept_jumps` the shortest pieces there are kept with whatever they miss by.
    """
    t = np.asarray(t, float)
    xyz = np.asarray(xyz, float)
    tol = np.broadcast_to(np.asarray(tol, float), t.shape)

    def fit(i, j, anyway=False):
        """The smallest polynomial for samples i..j (inclusive) that meets the tolerance, or None."""
        n = j - i + 1
        x = 2 * (t[i:j + 1] - t[i]) / (t[j] - t[i]) - 1
        limit = tol[i:j + 1]
        for degree in range(1 if anyway else 2, max_degree + 1):
            if n < 2 * (degree + 1) and not anyway:
                return None
            basis = np.polynomial.chebyshev.chebvander(x, degree)
            coef, *_ = np.linalg.lstsq(basis, xyz[i:j + 1], rcond=None)
            quantum = 0.5 * limit.min() / (degree + 1)
            ints = np.rint(coef / quantum)
            miss = np.linalg.norm(basis @ (ints * quantum) - xyz[i:j + 1], axis=1)
            if anyway or (miss <= limit).all():
                return degree, quantum, ints
        return None

    def cover(i, j, depth=0):
        whole = fit(i, j)
        cost = 3 * (whole[0] + 1) + 2 if whole else math.inf
        mid = (i + j) // 2
        # Halves are tried when the whole does not fit, or is of high degree and might be cheaper split.
        if whole and whole[0] <= 9:
            return cost, [(i, j, *whole)]
        if mid - i < 6:
            if whole:
                return cost, [(i, j, *whole)]
            if accept_jumps:
                return 8, [(i, j, *fit(i, j, anyway=True))]
            raise ValueError(f'samples too far apart near t = {t[i]:.3f} to {t[j]:.3f}')
        cost_a, a = cover(i, mid, depth + 1)
        cost_b, b = cover(mid, j, depth + 1)
        if whole and cost <= cost_a + cost_b:
            return cost, [(i, j, *whole)]
        return cost_a + cost_b, a + b

    _, pieces = cover(0, len(t) - 1)
    out = []
    for i, j, _degree, quantum, ints in pieces:
        q = float(f'{quantum:.3g}')
        coef = np.rint(ints * quantum / q).astype(np.int64)
        out.append([round(float(t[i]), 6), round(float(t[j]), 6), q, *(coef[:, k].tolist() for k in range(3))])
    return out


def chebyshev_at(pieces, t):
    """Positions at times t from the pieces (what the page computes)."""
    out = np.empty((len(t), 3))
    starts = np.array([p[0] for p in pieces])
    for k, when in enumerate(t):
        p = pieces[max(0, int(np.searchsorted(starts, when, side='right')) - 1)]
        x = 2 * (when - p[0]) / (p[1] - p[0]) - 1
        for axis in range(3):
            out[k, axis] = np.polynomial.chebyshev.chebval(x, np.array(p[3 + axis], float) * p[2])
    return out


# ---- precessing ellipse ----

def frame(ra, dec):
    """Axes of the plane whose pole is (ra, dec): x towards its ascending node on the equator, z the pole."""
    z = np.array([math.cos(dec) * math.cos(ra), math.cos(dec) * math.sin(ra), math.sin(dec)])
    x = np.array([-math.sin(ra), math.cos(ra), 0.0])
    return x, np.cross(z, x), z


# a (km), e, curly-pi at t = 0 and per day, tan(i/2), node at 0 and per day, longitude at 0, per day, per day², pole,
# and for moons that swing to and fro about their mean place (resonances, shared orbits): how far, phase, per day.
NAMES = ('a', 'e', 'w0', 'w1', 'g', 'n0', 'n1', 'l0', 'l1', 'l2', 'ra', 'dec', 's', 's0', 's1')


def ellipse_at(p, t):
    """Positions (km, ICRF axes) at times t (days) of the precessing ellipse p."""
    a, e, w0, w1, g, n0, n1, l0, l1, l2, ra, dec, *swing = p
    t = np.asarray(t, float)
    lam = l0 + l1 * t + l2 * t * t
    if swing:
        lam = lam + swing[0] * np.sin(swing[1] + swing[2] * t)
    h, k = e * np.sin(w0 + w1 * t), e * np.cos(w0 + w1 * t)
    P, Q = g * np.sin(n0 + n1 * t), g * np.cos(n0 + n1 * t)
    big_f = lam.copy()
    for _ in range(12):
        big_f -= (big_f + h * np.cos(big_f) - k * np.sin(big_f) - lam) / (1 - h * np.sin(big_f) - k * np.cos(big_f))
    beta = 1 / (1 + np.sqrt(np.maximum(1e-12, 1 - h * h - k * k)))
    cf, sf = np.cos(big_f), np.sin(big_f)
    X = a * ((1 - beta * h * h) * cf + beta * h * k * sf - k)
    Y = a * ((1 - beta * k * k) * sf + beta * h * k * cf - h)
    s2 = 1 + P * P + Q * Q
    u = ((1 - P * P + Q * Q) * X + 2 * P * Q * Y) / s2
    v = (2 * P * Q * X + (1 + P * P - Q * Q) * Y) / s2
    w = (-2 * P * X + 2 * Q * Y) / s2
    ex, ey, ez = frame(ra, dec)
    return u[:, None] * ex + v[:, None] * ey + w[:, None] * ez


def _osculating(r, v, gm, axes):
    """Equinoctial elements (h, k, P, Q, longitude) of each state in the plane `axes`."""
    ex, ey, ez = axes
    r = np.stack([r @ ex, r @ ey, r @ ez], 1)
    v = np.stack([v @ ex, v @ ey, v @ ez], 1)
    c = np.cross(r, v)
    cn = c / np.linalg.norm(c, axis=1)[:, None]
    P = cn[:, 0] / (1 + cn[:, 2])
    Q = -cn[:, 1] / (1 + cn[:, 2])
    s2 = 1 + P * P + Q * Q
    f = np.stack([1 - P * P + Q * Q, 2 * P * Q, -2 * P], 1) / s2[:, None]
    g = np.stack([2 * P * Q, 1 + P * P - Q * Q, 2 * Q], 1) / s2[:, None]
    rn = np.linalg.norm(r, axis=1)
    evec = np.cross(v, c) / gm - r / rn[:, None]
    h, k = (evec * g).sum(1), (evec * f).sum(1)
    a = 1 / (2 / rn - (v * v).sum(1) / gm)
    X, Y = (r * f).sum(1), (r * g).sum(1)
    beta = 1 / (1 + np.sqrt(np.maximum(1e-12, 1 - h * h - k * k)))
    root = np.sqrt(np.maximum(1e-12, 1 - h * h - k * k))
    cos_f = k + ((1 - k * k * beta) * X - h * k * beta * Y) / (a * root)
    sin_f = h + ((1 - h * h * beta) * Y - h * k * beta * X) / (a * root)
    big_f = np.arctan2(sin_f, cos_f)
    lam = big_f + h * np.cos(big_f) - k * np.sin(big_f)
    return a, h, k, P, Q, lam


def _unwrap(t, angle, rate):
    """Continuous angle, predicting each step with a rate that is refined on the way."""
    out = np.empty_like(angle)
    out[0] = angle[0]
    n = rate
    for i in range(1, len(t)):
        guess = out[0] + n * (t[i] - t[0])
        if i > 2:
            guess = out[i - 1] + n * (t[i] - t[i - 1])
        out[i] = guess + (angle[i] - guess + math.pi) % TAU - math.pi
        if i >= 8:
            lo = max(0, i - 400)
            n = np.polyfit(t[lo:i + 1] - t[lo], out[lo:i + 1] - out[lo], 1)[0]
    return out


def _turning(t, s, c, fastest):
    """Best (amplitude, phase, rate, offset) with c + i s = offset + A exp(i (phase + rate t))."""
    z = c + 1j * s
    span = t[-1] - t[0]
    rates = np.arange(-fastest, fastest, 0.6 / span)  # finer than the width of a peak
    centred = z - z.mean()
    power = np.concatenate([np.abs(np.exp(-1j * np.outer(part, t)) @ centred) for part in np.array_split(rates, 40)])
    peaks = [rates[i] for i in np.argsort(power)[-6:]]
    slow = np.linspace(-6 / span, 6 / span, 61)
    fine = np.concatenate([slow, *(np.linspace(r - 0.8 / span, r + 0.8 / span, 17) for r in peaks)])
    best = None
    for with_offset in (True, False):
        for w in fine:
            turn = np.exp(1j * w * t)
            basis = np.stack([turn, np.ones_like(turn)], 1) if with_offset else turn[:, None]
            coef, *_ = np.linalg.lstsq(basis, z, rcond=None)
            miss = float((np.abs(basis @ coef - z) ** 2).sum())
            if best is None or miss < best[0]:
                best = (miss, w, coef[0], coef[1] if with_offset else 0j)
    _, w, amp, offset = best
    return abs(amp), math.atan2(amp.imag, amp.real), w, offset


def _swing(t, lam):
    """The slow oscillation left in a longitude once its steady motion is taken out: size, phase, rate."""
    best = None
    for w in np.geomspace(math.pi / (t[-1] - t[0]), 0.5, 1500):
        basis = np.stack([np.sin(w * t), np.cos(w * t), np.ones_like(t), t], 1)
        coef, *_ = np.linalg.lstsq(basis, lam, rcond=None)
        miss = float(((basis @ coef - lam) ** 2).sum())
        if best is None or miss < best[0]:
            best = (miss, w, coef)
    _, w, coef = best
    return math.hypot(coef[0], coef[1]), math.atan2(coef[1], coef[0]), w, coef[2], coef[3]


def ellipse(near, far, span, good_enough=0.0):
    """Fit a precessing ellipse to states [(t, x, y, z, vx, vy, vz)] in km, km/s, t in days.

    near: closely spaced over a few turns, to learn the period. far: spread over the whole span.
    A swing about the mean place is added if the plain ellipse misses by more than `good_enough` km.
    Returns (parameters, residuals in km at the `far` points).
    """
    near, far = np.asarray(near, float), np.asarray(far, float)
    rn, vn = near[:, 1:4], near[:, 4:7]
    c = np.cross(rn, vn)
    # GM of the planet from the motion itself, as a circular-orbit mean (refined through the fit of a and n).
    acc = np.gradient(vn, near[:, 0] * 86400, axis=0)[1:-1]
    r_mid = rn[1:-1]
    turned = np.arccos(np.clip((rn[1:] * rn[:-1]).sum(1) / np.linalg.norm(rn[1:], axis=1) / np.linalg.norm(rn[:-1], axis=1), -1, 1))
    x = float(np.median(turned))
    # Differences over 2x radians understate the acceleration of a turning vector by sin(x)/x.
    gm = float(np.median(-(acc * r_mid).sum(1) * np.linalg.norm(r_mid, axis=1))) * x / math.sin(x)
    far_c = np.cross(far[:, 1:4], far[:, 4:7])
    far_c /= np.linalg.norm(far_c, axis=1)[:, None]
    pole = far_c.mean(0) / np.linalg.norm(far_c.mean(0))
    best = None
    for _ in range(3):
        ra, dec = math.atan2(pole[1], pole[0]), math.asin(max(-1, min(1, pole[2])))
        axes = frame(ra, dec)
        a_n, *_rest, lam_n = _osculating(rn, vn, gm, axes)
        rough = math.sqrt(gm / np.median(a_n) ** 3) * 86400
        lam_n = _unwrap(near[:, 0], lam_n, rough)
        rate = np.polyfit(near[:, 0], lam_n, 1)[0]
        a_f, h, k, P, Q, lam = _osculating(far[:, 1:4], far[:, 4:7], gm, axes)
        t = far[:, 0]
        lam = _unwrap(t, lam, rate)
        fastest = min(0.25, 0.35 * abs(rate))  # radians a day; Metis, the quickest, turns at 0.15
        g, n0, n1, offset = _turning(t, P, Q, fastest)
        e, w0, w1, _ = _turning(t, h, k, fastest)
        q2, q1, q0 = np.polyfit(t, lam, 2)
        best = [float(np.median(a_f)), e, w0, w1, g, n0, n1, q0, q1, q2, ra, dec]
        # The offset of (P, Q) is a tilt of the plane the node turns about: fold it into the pole, once or twice.
        p_off, q_off = offset.imag, offset.real
        if math.hypot(p_off, q_off) < 1e-7 or abs(n1) * span < 0.5:
            break
        s2 = 1 + p_off ** 2 + q_off ** 2
        ex, ey, ez = axes
        tilt = np.array([2 * p_off, -2 * q_off, 1 - p_off ** 2 - q_off ** 2]) / s2
        pole = tilt[0] * ex + tilt[1] * ey + tilt[2] * ez
        pole /= np.linalg.norm(pole)
    a0 = best[0]
    scale = np.array([a0 * 1e-3, 1e-3, 1, 1 / span, 1e-3, 1, 1 / span, 1e-2, 1e-2 / span, 1e-2 / span ** 2, 1e-2, 1e-2,
                      1e-2, 1, 1 / span])

    def solve(start):
        start = np.array(start, float)
        unit = scale[:len(start)]

        def miss(x):
            return ((ellipse_at(start + x * unit, far[:, 0]) - far[:, 1:4]) / a0 * 1e3).ravel()

        solved = least_squares(miss, np.zeros(len(start)), method='trf', x_scale='jac', max_nfev=200)
        p = start + solved.x * unit
        return p, np.linalg.norm(ellipse_at(p, far[:, 0]) - far[:, 1:4], axis=1)

    p, residual = solve(best)
    if residual.max() > good_enough > 0:
        size, phase, rate, l0, l1 = _swing(t, lam)
        swung = [*best[:7], l0, l1, 0.0, *best[10:12], size, phase, rate]
        q, r = solve(swung)
        if r.max() < 0.6 * residual.max():
            p, residual = q, r
    return p, residual
