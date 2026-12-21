"""Pixel <-> sky for a NOIRLab release image, from the values NOIRLab publishes with it.

Each NOIRLab image page links to WorldWide Telescope with the image's astrometry for its 1280 px
"screen" copy: the sky position (ra, dec) of a reference pixel (x, y), the scale in arcseconds per
screen pixel and a rotation. Measured against the HiPS survey (DSS2) on 21 December 2026 for
noirlab2616a, noirlab2618a and noirlab2625a: x counts from the left edge and y from the BOTTOM edge,
and north is (180 - rotation) degrees anticlockwise from straight up ("North is N deg left of
vertical" on the page). The images are gnomonic (TAN) and not mirrored: east is 90 deg anticlockwise
from north, as on the sky.

Here pixels count from the top-left corner of the copy that is tiled (x right, y down; pixel i spans
[i, i + 1)). Standard library only, so the CI tiling script and the data tool share it; the page has
the same arithmetic in app/js/tiles.js.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass

SCREEN_WIDTH = 1280  # NOIRLab's screen copy, whose pixels the WorldWide Telescope values are in


@dataclass(frozen=True)
class ImageWcs:
    ra: float          # sky position of the reference pixel, degrees (ICRS)
    dec: float
    x: float           # reference pixel in this copy, from the left edge
    y: float           # reference pixel in this copy, from the top edge
    scale: float       # degrees per pixel of this copy
    north_left: float  # degrees north is turned anticlockwise from straight up

    def as_json(self) -> dict:
        return asdict(self)  # full precision: a rounded scale moves the far corner by milliarcseconds


def from_wwt(ra: float, dec: float, x: float, y_from_bottom: float, arcsec_per_screen_px: float, rotation: float,
             copy_width: int, copy_height: int) -> ImageWcs:
    """The WCS of a copy copy_width x copy_height px, from WorldWide Telescope values for the 1280 px copy."""
    k = copy_width / SCREEN_WIDTH
    return ImageWcs(ra=ra, dec=dec, x=x * k, y=copy_height - y_from_bottom * k,
                    scale=arcsec_per_screen_px / 3600 / k, north_left=180.0 - rotation)


def _turn(w: ImageWcs) -> tuple[float, float]:
    t = math.radians(w.north_left)
    return math.cos(t), math.sin(t)


def pixel_to_sky(w: ImageWcs, x: float, y: float) -> tuple[float, float]:
    c, s = _turn(w)
    u, v = (x - w.x) * w.scale, (w.y - y) * w.scale         # degrees, right and up in the picture
    xi, eta = -c * u - s * v, -s * u + c * v                 # degrees, east and north on the tangent plane
    xi, eta = math.radians(xi), math.radians(eta)
    a0, d0 = math.radians(w.ra), math.radians(w.dec)
    rho = math.hypot(xi, eta)
    if rho == 0:
        return w.ra % 360, w.dec
    cc = math.atan(rho)
    dec = math.asin(math.cos(cc) * math.sin(d0) + eta * math.sin(cc) * math.cos(d0) / rho)
    ra = a0 + math.atan2(xi * math.sin(cc), rho * math.cos(d0) * math.cos(cc) - eta * math.sin(d0) * math.sin(cc))
    return math.degrees(ra) % 360, math.degrees(dec)


def sky_to_pixel(w: ImageWcs, ra: float, dec: float) -> tuple[float, float]:
    a, d = math.radians(ra), math.radians(dec)
    a0, d0 = math.radians(w.ra), math.radians(w.dec)
    cosc = math.sin(d0) * math.sin(d) + math.cos(d0) * math.cos(d) * math.cos(a - a0)
    if cosc <= 0:
        raise ValueError('position is on the far side of the image')
    xi = math.degrees(math.cos(d) * math.sin(a - a0) / cosc)
    eta = math.degrees((math.cos(d0) * math.sin(d) - math.sin(d0) * math.cos(d) * math.cos(a - a0)) / cosc)
    c, s = _turn(w)
    u, v = -c * xi - s * eta, -s * xi + c * eta              # the turn is its own inverse
    return w.x + u / w.scale, w.y - v / w.scale


def corners(w: ImageWcs, width: int, height: int) -> list[tuple[float, float]]:
    """The copy's outer corners on the sky: top-left, top-right, bottom-right, bottom-left."""
    return [pixel_to_sky(w, x, y) for x, y in ((0, 0), (width, 0), (width, height), (0, height))]
