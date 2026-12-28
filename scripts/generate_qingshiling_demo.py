# -*- coding: utf-8 -*-
"""
Generate QingShiLing Demo assets for O-Replay:
  1. (Optional) Compress source base map passed via --src-map or OREPLAY_SRC_MAP
     -> demo/qingshiling_base_2048.jpg (2048x2048 JPEG Q82)
  2. Read demo/qingshiling_course.json (O-SIM.course NW:E,S:m 2000x2000m)
     and synthesize 2 realistic head-to-head PK runner tracks (Runner A red / Runner B blue)
     with authentic route-choice divergence on the 932m long leg 44->45 (14->15).
     -> demo/qingshiling_demo_bundle.json
"""
import argparse, os, json, math, random
from PIL import Image

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COURSE_JSON = os.path.join(REPO_ROOT, 'demo', 'qingshiling_course.json')
OUT_MAP = os.path.join(REPO_ROOT, 'demo', 'qingshiling_base_2048.jpg')
OUT_BUNDLE = os.path.join(REPO_ROOT, 'demo', 'qingshiling_demo_bundle.json')

IMG_SIZE = 2048
MAP_M = 2000.0
SCALE_PX_PER_M = IMG_SIZE / MAP_M  # 1.024 px/m

def m_to_px(x_m, y_m):
    return x_m * SCALE_PX_PER_M, y_m * SCALE_PX_PER_M

def clamp(v, lo, hi):
    return max(lo, min(hi, v))

def catmull_rom(pts, samples_per_seg=14):
    """Smooth spline through control waypoints [(x,y), ...]."""
    if len(pts) < 2:
        return list(pts)
    ext = [pts[0]] + list(pts) + [pts[-1]]
    out = []
    for i in range(1, len(ext) - 2):
        p0, p1, p2, p3 = ext[i-1], ext[i], ext[i+1], ext[i+2]
        for s in range(samples_per_seg):
            t = s / samples_per_seg
            t2, t3 = t * t, t * t * t
            x = 0.5 * ((2*p1[0]) + (-p0[0]+p2[0])*t + (2*p0[0]-5*p1[0]+4*p2[0]-p3[0])*t2 + (-p0[0]+3*p1[0]-3*p2[0]+p3[0])*t3)
            y = 0.5 * ((2*p1[1]) + (-p0[1]+p2[1])*t + (2*p0[1]-5*p1[1]+4*p2[1]-p3[1])*t2 + (-p0[1]+3*p1[1]-3*p2[1]+p3[1])*t3)
            out.append((x, y))
    out.append(pts[-1])
    return out

def resample_polyline(pts, step_m=8.0):
    """Resample polyline by arc length (in meters)."""
    out = [pts[0]]
    acc = 0.0
    for i in range(1, len(pts)):
        x0, y0 = pts[i-1]
        x1, y1 = pts[i]
        d = math.hypot(x1 - x0, y1 - y0)
        if d < 1e-6:
            continue
        rem = step_m - acc
        pos = 0.0
        while pos + rem <= d:
            pos += rem
            u = pos / d
            out.append((x0 + (x1 - x0) * u, y0 + (y1 - y0) * u))
            rem = step_m
        acc = d - pos
    if math.hypot(out[-1][0] - pts[-1][0], out[-1][1] - pts[-1][1]) > 1.5:
        out.append(pts[-1])
    return out

def synth_runner(course, seed, tag, color, base_speed_mps, style):
    """
    Generate realistic orienteering runner track along course['points'].
    Track tuple format (matches O-Replay canonical format):
      [x_px, y_px, t_sec, dist_m, speed_mps, ele_m, hr_bpm, cad_spm, map_part(0)]
    """
    rng = random.Random(seed)
    pts_raw = course['points']
    marked = {m['leg']: m['via'] for m in course.get('marked', [])}

    # Build control list (S, 1..19, F) with display labels matching standard numbering
    controls = []
    for idx, pt in enumerate(pts_raw):
        px, py = m_to_px(pt['x'], pt['y'])
        disp_id = 'S' if pt['kind'] == 'start' else ('F' if pt['kind'] == 'finish' else str(idx))
        controls.append({
            'id': disp_id,
            'code': pt['code'],
            'kind': pt['kind'],
            'map': 'A',
            'x': round(px, 1),
            'y': round(py, 1),
            'x_m': round(pt['x'], 2),
            'y_m': round(pt['y'], 2),
            'iof': pt.get('iof', {}),
        })

    # Synthesize waypoints leg by leg (including optional subtle deviations & dramatic 44->45 split)
    track = []
    legs = []
    matched_controls = []
    cum_t = 0.0
    cum_d = 0.0
    hr = 132.0
    ele_base = 85.0

    # Synthetic elevation field (ridge NE, valley SW, hills around center)
    def ele_fn(xm, ym):
        return (
            ele_base
            + 38.0 * math.sin(xm / 420.0 + 0.5) * math.cos(ym / 460.0)
            + 26.0 * math.exp(-((xm - 1150.0)**2 + (ym - 520.0)**2) / (2 * 480.0**2))
            + 18.0 * math.exp(-((xm - 450.0)**2 + (ym - 1350.0)**2) / (2 * 380.0**2))
        )

    matched_controls.append({
        'id': controls[0]['id'], 'code': controls[0]['code'], 'map': 'A',
        'x': controls[0]['x'], 'y': controls[0]['y'], 'idx': 0, 't': 0.0
    })

    for li in range(len(pts_raw) - 1):
        p1, p2 = pts_raw[li], pts_raw[li + 1]
        x1, y1 = p1['x'], p1['y']
        x2, y2 = p2['x'], p2['y']
        dx, dy = x2 - x1, y2 - y1
        str_d = math.hypot(dx, dy)
        nx, ny = (-dy / max(1e-6, str_d), dx / max(1e-6, str_d))

        c_from_code = p1['code']
        c_to_code = p2['code']
        from_disp = controls[li]['id']
        to_disp = controls[li + 1]['id']

        leg_wps = [(x1, y1)]
        slow_spot_frac = None
        slow_penalty = 1.0
        leg_speed_factor = rng.uniform(0.92, 1.08)

        # Finish marked route (leg index 19)
        if li in marked and marked[li]:
            for v in marked[li]:
                leg_wps.append((v['x'], v['y']))
        # Signature 932m Monster Leg: 44 -> 45 (index 14 -> 15)
        elif c_from_code == '44' and c_to_code == '45':
            if style == 'aggressive':
                # North high-line direct cut (slightly shorter, tiny hesitation near control 45)
                leg_wps.extend([
                    (x1 - 180, y1 - 180),
                    (x1 - 430, y1 - 265),
                    (x2 + 230, y2 - 120),
                    (x2 + 65, y2 - 22),
                ])
                slow_spot_frac = 0.88
                slow_penalty = 0.58
                leg_speed_factor = 0.99
            else:
                # South road/contour sweep (slightly longer, faster running, overtakes!)
                leg_wps.extend([
                    (x1 - 190, y1 + 45),
                    (x1 - 460, y1 + 25),
                    (x1 - 690, y1 - 115),
                    (x2 + 125, y2 + 125),
                ])
                leg_speed_factor = 1.07
        # Long leg 37 -> 38 (375m)
        elif c_from_code == '37' and c_to_code == '38':
            side = 1 if style == 'aggressive' else -1
            leg_wps.append(((x1+x2)/2 + nx * side * 52, (y1+y2)/2 + ny * side * 52))
            if style == 'steady':
                leg_speed_factor = 0.94
        # Long leg 42 -> 43 (461m)
        elif c_from_code == '42' and c_to_code == '43':
            side = -1 if style == 'aggressive' else 1
            leg_wps.extend([
                (x1 + dx * 0.32 + nx * side * 68, y1 + dy * 0.32 + ny * side * 68),
                (x1 + dx * 0.72 + nx * side * 42, y1 + dy * 0.72 + ny * side * 42),
            ])
            if style == 'aggressive':
                slow_spot_frac = 0.79
                slow_penalty = 0.55
        # Short/medium technical legs: realistic gentle curve + slight choice differences
        else:
            amp = min(65.0, str_d * rng.uniform(0.10, 0.24))
            sign = rng.choice([-1, 1])
            n_mid = 2 if str_d > 260 else 1
            for k in range(1, n_mid + 1):
                f = k / (n_mid + 1)
                bend = math.sin(f * math.pi) * amp * sign
                jit_n = rng.uniform(-16, 16)
                leg_wps.append((x1 + dx * f + nx * (bend + jit_n), y1 + dy * f + ny * (bend + jit_n)))
            # Occasional realistic small control hesitation
            if (style == 'steady' and c_to_code in ('35', '39', '48')) or (style == 'aggressive' and c_to_code in ('33', '41')):
                slow_spot_frac = rng.uniform(0.76, 0.90)
                slow_penalty = rng.uniform(0.45, 0.62)

        leg_wps.append((x2, y2))
        smooth = catmull_rom(leg_wps, samples_per_seg=14)
        sampled = resample_polyline(smooth, step_m=9.0)

        i1 = max(0, len(track) - 1) if track else 0
        t1 = cum_t
        d1 = cum_d
        leg_climb = 0.0
        leg_low_s = 0.0
        hr_sum = 0.0
        hr_cnt = 0

        start_j = 0 if li == 0 else 1
        for j in range(start_j, len(sampled)):
            xm, ym = clamp(sampled[j][0], 10, MAP_M - 10), clamp(sampled[j][1], 10, MAP_M - 10)
            px, py = m_to_px(xm, ym)
            ele = ele_fn(xm, ym)

            if j > start_j or (li > 0 and j == 1):
                prev_x_m = track[-1][0] / SCALE_PX_PER_M
                prev_y_m = track[-1][1] / SCALE_PX_PER_M
                seg_d = math.hypot(xm - prev_x_m, ym - prev_y_m)
                seg_de = ele - track[-1][5]
                if seg_de > 0:
                    leg_climb += seg_de
                slope = seg_de / max(1.0, seg_d)
                slope_factor = clamp(1.0 - slope * 1.9, 0.56, 1.18)

                frac = j / max(1, len(sampled) - 1)
                hes_factor = 1.0
                if slow_spot_frac is not None and abs(frac - slow_spot_frac) < 0.08:
                    hes_factor = slow_penalty

                # Finish chute sprint boost!
                sprint_factor = 1.24 if c_to_code == 'F' else 1.0
                spd = clamp(base_speed_mps * leg_speed_factor * slope_factor * hes_factor * sprint_factor + rng.uniform(-0.14, 0.14), 0.72, 5.2)
                dt = seg_d / spd
                cum_t += dt
                cum_d += seg_d
                if spd < 1.1:
                    leg_low_s += dt
                target_hr = 148.0 + (spd - 2.6) * 14.0 + max(0.0, slope) * 110.0 + (8.0 if c_to_code == 'F' else 0.0)
                hr = clamp(hr + (target_hr - hr) * 0.18 + rng.uniform(-1.0, 1.0), 118, 189)
            else:
                spd = base_speed_mps * 0.9

            hr_sum += hr
            hr_cnt += 1
            cad = int(clamp(152 + spd * 8.5 + rng.uniform(-3, 3), 120, 198))
            track.append([
                round(px, 1), round(py, 1), round(cum_t, 1), round(cum_d, 1),
                round(spd, 2), round(ele, 1), int(round(hr)), cad, 0
            ])

        i2 = len(track) - 1
        dt_leg = cum_t - t1
        act_d = cum_d - d1
        detour = ((act_d / str_d) - 1.0) * 100.0 if str_d > 1 else 0.0
        pace_s = dt_leg / (act_d / 1000.0) if act_d > 5 else 0.0

        legs.append({
            'id': f'{from_disp}→{to_disp}',
            'from': from_disp,
            'to': to_disp,
            'fromCode': c_from_code,
            'toCode': c_to_code,
            'map': 'A',
            'i1': i1, 'i2': i2,
            't1': round(t1, 1), 't2': round(cum_t, 1), 'dt': round(dt_leg, 1),
            'act_d': round(act_d, 1), 'str_d': round(str_d, 1),
            'detour': round(detour, 1), 'pace_s': round(pace_s, 1),
            'climb': round(leg_climb, 1), 'avg_hr': round(hr_sum / max(1, hr_cnt), 1),
            'low_s': round(leg_low_s)
        })
        matched_controls.append({
            'id': controls[li + 1]['id'], 'code': controls[li + 1]['code'], 'map': 'A',
            'x': controls[li + 1]['x'], 'y': controls[li + 1]['y'], 'idx': i2, 't': round(cum_t, 1)
        })

    # Recompute climb with 1.5m hysteresis filter
    filt_climb = 0.0
    ref_e = track[0][5]
    for p in track[1:]:
        if p[5] > ref_e + 1.5:
            filt_climb += p[5] - ref_e
            ref_e = p[5]
        elif p[5] < ref_e - 1.5:
            ref_e = p[5]
    avg_hr = sum(p[6] for p in track) / len(track)
    max_hr = max(p[6] for p in track)

    return {
        'id': f'demo-{tag}',
        'tag': tag,
        'name': f'Demo {tag}',
        'source': 'synthetic-demo',
        'color': color,
        'visible': True,
        'track': track,
        'controls': matched_controls,
        'legs': legs,
        'meta': {
            'total_dist': round(cum_d, 1),
            'total_time': round(cum_t, 1),
            'total_climb': round(filt_climb, 1),
            'avg_hr': round(avg_hr, 1),
            'max_hr': int(max_hr),
            'reading_moving_s': 0,
            'reading_stopped_s': 0,
        }
    }

def main():
    parser = argparse.ArgumentParser(description='Generate O-Replay Qingshiling demo bundle.')
    parser.add_argument('--src-map', default=os.environ.get('OREPLAY_SRC_MAP', ''), help='Optional path to high-res source map PNG/JPG')
    args = parser.parse_args()

    assert os.path.exists(COURSE_JSON), f'Missing {COURSE_JSON}'

    # 1. Optionally compress base map to 2048x2048 JPEG Q82
    if args.src_map:
        assert os.path.exists(args.src_map), f'Missing {args.src_map}'
        im = Image.open(args.src_map).convert('RGB')
        im2 = im.resize((IMG_SIZE, IMG_SIZE), Image.Resampling.LANCZOS)
        im2.save(OUT_MAP, 'JPEG', quality=82, optimize=True, progressive=True)
        print(f'Saved {OUT_MAP}: {im2.size}, {os.path.getsize(OUT_MAP)/1024:.1f} KB')
    elif os.path.exists(OUT_MAP):
        print(f'Reusing existing {OUT_MAP} ({os.path.getsize(OUT_MAP)/1024:.1f} KB)')
    else:
        raise FileNotFoundError(f'Missing {OUT_MAP}; pass --src-map or set OREPLAY_SRC_MAP')

    # 2. Build demo bundle
    with open(COURSE_JSON, 'r', encoding='utf-8') as f:
        course = json.load(f)

    runner_a = synth_runner(course, seed=20261228, tag='RED', color='#dc2626', base_speed_mps=2.92, style='aggressive')
    runner_b = synth_runner(course, seed=20261229, tag='BLUE', color='#2563eb', base_speed_mps=2.84, style='steady')

    controls_px = []
    for idx, pt in enumerate(course['points']):
        px, py = m_to_px(pt['x'], pt['y'])
        disp_id = 'S' if pt['kind'] == 'start' else ('F' if pt['kind'] == 'finish' else str(idx))
        controls_px.append({
            'id': disp_id, 'code': pt['code'], 'kind': pt['kind'],
            'map': 'A', 'x': round(px, 1), 'y': round(py, 1),
            'iof': pt.get('iof', {})
        })

    marked_px = []
    for m in course.get('marked', []):
        marked_px.append({
            'leg': m['leg'],
            'via': [[round(v['x'] * SCALE_PX_PER_M, 1), round(v['y'] * SCALE_PX_PER_M, 1)] for v in m.get('via', [])]
        })

    # Compute course straight-line distance
    course_dist = 0.0
    for i in range(len(course['points']) - 1):
        p1, p2 = course['points'][i], course['points'][i + 1]
        course_dist += math.hypot(p2['x'] - p1['x'], p2['y'] - p1['y'])

    bundle = {
        'schema': 'O-Replay.bundle.v1',
        'demo': True,
        'course': {
            'title': '青石岭 · 中距离示范赛（O-SIM 合作 Demo）',
            'titleEn': 'Qingshiling · Middle Distance Demo (O-SIM Collab)',
            'subtitle': '1:10,000 · 5m · 示例地图与路线：O-SIM 合作提供 · 轨迹为模拟 PK 演示数据',
            'subtitleEn': '1:10,000 · 5m · Sample map & course courtesy of O-SIM · Simulated PK Demo Tracks',
            'scale': course.get('sheet', {}).get('scale', 10000),
            'mapWidthM': MAP_M,
            'mapHeightM': MAP_M,
            'imgW': IMG_SIZE,
            'imgH': IMG_SIZE,
            'scalePxPerM': round(SCALE_PX_PER_M, 5),
            'courseDist': round(course_dist),
            'drawOverprint': True,
            'hasDualMap': False,
            'controls': controls_px,
            'marked': marked_px,
        },
        'runners': [runner_a, runner_b],
    }
    with open(OUT_BUNDLE, 'w', encoding='utf-8') as f:
        json.dump(bundle, f, ensure_ascii=False, separators=(',', ':'))

    print(f'Saved {OUT_BUNDLE}: {os.path.getsize(OUT_BUNDLE)/1024:.1f} KB')
    print(f'Course: {len(controls_px)} controls, straight dist {course_dist:.0f} m')
    for r in [runner_a, runner_b]:
        leg15 = [l for l in r['legs'] if l['fromCode'] == '44' and l['toCode'] == '45'][0]
        print(f"  {r['tag']}: pts={len(r['track'])}, time={r['meta']['total_time']:.1f}s ({int(r['meta']['total_time']//60)}:{int(r['meta']['total_time']%60):02d}), dist={r['meta']['total_dist']:.0f}m, 44->45={leg15['dt']:.1f}s ({leg15['act_d']:.0f}m / +{leg15['detour']:.0f}%)")

if __name__ == '__main__':
    main()
