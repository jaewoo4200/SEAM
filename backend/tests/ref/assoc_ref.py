"""Independent reference of SEAM's truth-free association (#26) and of the
NEES of a stored track (#27), numpy only: nothing here imports seam_studio.

The association works per TX -> RX link on one frame's measurement list:
every track's prediction (x, P) is gated on the joint innovation of the
chosen components (range sum, Doppler; a measurement without Doppler uses
its range), d^2 = nu^T S^-1 nu with S = H P H^T + diag(sigma^2), d^2 <= gate.
NN takes the gated pairs in ascending d^2 (ties: track, then measurement
order), each side once; GNN is the assignment of maximum cardinality with
the least total d^2, found here by enumerating every matching (small
problems only). The scores follow the tracker's evaluation rules:
misassociated = taken measurements of another origin; missed = links with a
measurement of the target where the track took none of the target's.
"""

import itertools

import numpy as np


def range_sum(p, t, s):
    """|p - t| + |p - s| and its gradient in p."""
    p, t, s = (np.asarray(a, dtype=float) for a in (p, t, s))
    a, b = p - t, p - s
    na, nb = np.linalg.norm(a), np.linalg.norm(b)
    return na + nb, a / na + b / nb


def doppler(x, tx, rx, lam):
    """Bistatic Doppler (positive = closing) of state x = [p, v] with moving
    nodes tx = (t, v_t), rx = (s, v_s), and its gradient in x:
    f = (v_t . u - v_s . w + v . (w - u)) / lam, u = (p - t)/|p - t|,
    w = (s - p)/|s - p|; du/dp = (I - u u^T)/|p - t|, dw/dp = -(I - w w^T)/|s - p|."""
    x = np.asarray(x, dtype=float)
    p, v = x[:3], x[3:]
    t, vt = (np.asarray(a, dtype=float) for a in tx)
    s, vs = (np.asarray(a, dtype=float) for a in rx)
    rt, rs = np.linalg.norm(p - t), np.linalg.norm(s - p)
    u, w = (p - t) / rt, (s - p) / rs
    f = (vt @ u - vs @ w + v @ (w - u)) / lam
    I3 = np.eye(3)
    du = (I3 - np.outer(u, u)) / rt
    dw = -(I3 - np.outer(w, w)) / rs
    grad_p = (du.T @ vt - dw.T @ vs + dw.T @ v - du.T @ v) / lam
    return f, np.concatenate([grad_p, (w - u) / lam])


def predict_dwna(x, P, dt, sigma_a):
    """Constant velocity with piecewise-constant white acceleration."""
    F = np.eye(6)
    F[:3, 3:] = dt * np.eye(3)
    G = np.vstack([dt * dt / 2.0 * np.eye(3), dt * np.eye(3)])
    return F @ x, F @ P @ F.T + sigma_a * sigma_a * G @ G.T


def gate_d2(x, P, meas, nodes, lam, components):
    """d^2 of one measurement dict (tx_id, rx_id, range_sum_m, doppler_hz,
    sigma_range_m, sigma_doppler_hz) against (x, P); None when no component."""
    tx, rx = nodes[meas["tx_id"]], nodes[meas["rx_id"]]
    nu, rows, var = [], [], []
    if "range" in components:
        h, g = range_sum(x[:3], tx[0], rx[0])
        nu.append(meas["range_sum_m"] - h)
        rows.append(np.concatenate([g, np.zeros(3)]))
        var.append(meas["sigma_range_m"] ** 2)
    if "doppler" in components and meas.get("doppler_hz") is not None:
        h, g = doppler(x, tx, rx, lam)
        nu.append(meas["doppler_hz"] - h)
        rows.append(g)
        var.append(meas["sigma_doppler_hz"] ** 2)
    if not nu:
        return None
    H = np.array(rows)
    S = H @ P @ H.T + np.diag(var)
    v = np.array(nu)
    return float(v @ np.linalg.solve(S, v))


def nn_pairs(d2):
    """d2: {(track, measurement): d^2} of gated pairs."""
    out, used_t, used_m = [], set(), set()
    for (t, m), _ in sorted(d2.items(), key=lambda kv: (kv[1], kv[0][0], kv[0][1])):
        if t not in used_t and m not in used_m:
            used_t.add(t)
            used_m.add(m)
            out.append((t, m))
    return sorted(out)


def gnn_pairs(d2, n_tracks, n_meas):
    """Brute force: every matching inside the gate, maximum cardinality,
    then least total d^2."""
    best = (0, 0.0, [])
    tracks = range(n_tracks)
    for k in range(min(n_tracks, n_meas), 0, -1):
        for ts in itertools.combinations(tracks, k):
            for ms in itertools.permutations(range(n_meas), k):
                pairs = list(zip(ts, ms))
                if all(p in d2 for p in pairs):
                    total = sum(d2[p] for p in pairs)
                    if (k, -total) > (best[0], -best[1]) or not best[2]:
                        best = (k, total, sorted(pairs))
        if best[2]:
            return best[2]
    return []


def assign(method, tracks, measurements, nodes, lam, gate, components):
    """tracks: [(key, x, P)]; measurements: list of dicts with "index".
    Returns {key: sorted measurement indices} (nn / gnn)."""
    out = {key: [] for key, _, _ in tracks}
    by_link = {}
    for m in measurements:
        by_link.setdefault((m["tx_id"], m["rx_id"]), []).append(m)
    for link_meas in by_link.values():
        d2 = {}
        for ti, (_, x, P) in enumerate(tracks):
            for mi, m in enumerate(link_meas):
                g = gate_d2(np.asarray(x), np.asarray(P), m, nodes, lam, components)
                if g is not None and g <= gate:
                    d2[(ti, mi)] = g
        if not d2:
            continue
        pairs = nn_pairs(d2) if method == "nn" else gnn_pairs(d2, len(tracks), len(link_meas))
        for ti, mi in pairs:
            out[tracks[ti][0]].append(link_meas[mi]["index"])
    return {k: sorted(v) for k, v in out.items()}


def score(taken, measurements, target):
    """(misassociated, missed) of a track reported for ``target``."""
    by_index = {m["index"]: m for m in measurements}
    link = lambda m: (m["tx_id"], m["rx_id"])  # noqa: E731
    mis = sum(1 for i in taken if by_index[i]["origin"] != target)
    true_links = {link(m) for m in measurements if m["origin"] == target}
    hit = {link(by_index[i]) for i in taken if by_index[i]["origin"] == target}
    return mis, len(true_links - hit)


def upper_to_matrix(values):
    """The symmetric 6x6 matrix of 21 row-major upper-triangle entries."""
    P = np.zeros((6, 6))
    it = iter(values)
    for i in range(6):
        for j in range(i, 6):
            P[i, j] = P[j, i] = next(it)
    return P


def nees(position, velocity, covariance_upper, position_true, velocity_true):
    """(6-D NEES, position NEES) from a stored estimate."""
    P = upper_to_matrix(covariance_upper)
    e = np.array([*position, *velocity], dtype=float) - np.array(
        [*position_true, *velocity_true], dtype=float
    )
    full = float(e @ np.linalg.solve(P, e))
    pos = float(e[:3] @ np.linalg.solve(P[:3, :3], e[:3]))
    return full, pos

