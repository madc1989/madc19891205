# -*- coding: utf-8 -*-
"""转写：媒体 → segments（分块 + 断点续跑）。

用法: python 转写.py --src <媒体> --out <目录> [--model small] [--cpu-threads 4] [--chunk-minutes 15] [--force]
产物: <out>/parts/partNN.json
stdout 最后一行: SUMMARY {json}
退出码: 0 全成功 / 7 部分块失败 / 6 全失败
"""
import argparse, hashlib, json, os, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
SCENE = os.path.dirname(HERE)
ENV = os.path.join(SCENE, '环境')
os.environ.setdefault('HF_ENDPOINT', 'https://hf-mirror.com')
os.environ.setdefault('HF_HOME', os.path.join(ENV, '.hf-cache'))
os.environ.setdefault('HF_HUB_DISABLE_XET', '1')
os.environ['TMP'] = os.environ['TEMP'] = os.path.join(ENV, 'tmp')


def probe_duration(p):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p],
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    s = (r.stdout or '').strip()
    try:
        return float(s)
    except Exception:
        return 0.0


def sha1_file(p, chunk=1 << 20):
    h = hashlib.sha1()
    with open(p, 'rb') as f:
        while True:
            b = f.read(chunk)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def cut(src, start, dur, dst):
    r = subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y',
                        '-ss', '%.3f' % start, '-t', '%.3f' % dur, '-i', src,
                        '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', dst],
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode != 0:
        raise RuntimeError('ffmpeg 切块失败: ' + (r.stderr or '')[:400])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--src', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--model', default='small')
    ap.add_argument('--cpu-threads', type=int, default=4)
    ap.add_argument('--chunk-minutes', type=float, default=15.0)
    ap.add_argument('--force', action='store_true')
    a = ap.parse_args()

    parts_dir = os.path.join(a.out, 'parts')
    os.makedirs(parts_dir, exist_ok=True)
    tmp_dir = os.path.join(ENV, 'tmp')
    os.makedirs(tmp_dir, exist_ok=True)

    total = probe_duration(a.src)
    if total <= 0:
        print('SUMMARY ' + json.dumps({'error': 'E_AUDIO', 'detail': 'ffprobe 读不出时长'}, ensure_ascii=False))
        return 5

    chunk_sec = max(60.0, a.chunk_minutes * 60.0)
    n = max(1, int((total + chunk_sec - 1e-6) // chunk_sec))
    plan = []
    for i in range(n):
        s = i * chunk_sec
        e = min(total, s + chunk_sec)
        plan.append((i, s, e))

    from faster_whisper import WhisperModel
    model_ref = os.path.join(ENV, '模型', 'faster-whisper-%s' % a.model)
    if not os.path.exists(os.path.join(model_ref, 'model.bin')):
        model_ref = a.model
    model = WhisperModel(model_ref, device='cpu', compute_type='int8', cpu_threads=a.cpu_threads)

    done, failed = [], []
    for i, s, e in plan:
        part = os.path.join(parts_dir, 'part%02d.json' % i)
        wav = os.path.join(tmp_dir, 'chunk%02d.wav' % i)
        try:
            cut(a.src, s, e - s, wav)
        except Exception as ex:
            failed.append({'part': i, 'reason': str(ex)})
            continue
        sha = sha1_file(wav)
        if not a.force and os.path.exists(part):
            try:
                old = json.load(open(part, encoding='utf-8'))
                if old.get('audioSha1') == sha and old.get('model') == a.model:
                    print('[skip] part%02d 已存在且 hash 一致' % i, flush=True)
                    done.append(i)
                    try:
                        os.remove(wav)
                    except OSError:
                        pass
                    continue
            except Exception:
                pass
        t0 = time.time()
        try:
            # ★ 判据不是「有没有声音」，是「出来的文本是不是语言」：
            #   1) VAD 0 段 → 关掉再试（带伴奏翻唱会把整段判成非语音）
            #   2) 出了段但文本高度雷同 → 重复幻觉（演唱 / 自创语言 / 纯音乐 / 水印）
            #   两种情况结论都一样：这条素材没有可转写的文字，不做素材，别重试。
            segs, used_vad, why, stats = [], True, [], None
            for vad in (True, False):
                raw, info = model.transcribe(wav, language='zh', beam_size=5, temperature=0.0, vad_filter=vad)
                raw = list(raw)
                cand = [{'start': round(float(sg.start), 3), 'end': round(float(sg.end), 3), 'text': sg.text.strip()}
                        for sg in raw]
                cand = [x for x in cand if x['text']]
                bad, st = None, None
                if cand:
                    txt = ''.join(x['text'] for x in cand)
                    nc = len(txt) or 1
                    kana = sum(1 for ch in txt if u'\u3040' <= ch <= u'\u30ff')
                    uniq = len({x['text'] for x in cand})
                    lps = [float(sg.avg_logprob) for sg in raw if getattr(sg, 'avg_logprob', None) is not None]
                    nsp = [float(sg.no_speech_prob) for sg in raw if getattr(sg, 'no_speech_prob', None) is not None]
                    st = {'segs': len(cand), 'uniq': uniq, 'kanaRatio': round(kana * 1.0 / nc, 3),
                          'meanLogprob': round(sum(lps) / len(lps), 3) if lps else None,
                          'meanNoSpeech': round(sum(nsp) / len(nsp), 3) if nsp else None}
                    cjk = sum(1 for ch in txt if u'\u4e00' <= ch <= u'\u9fff')
                    st['cjkRatio'] = round(cjk * 1.0 / nc, 3)
                    st['charDiv'] = round(len(set(txt)) * 1.0 / nc, 3)
                    if len(cand) >= 5 and uniq * 1.0 / len(cand) < 0.3:
                        bad = '重复幻觉（%d 段只有 %d 种文本）' % (len(cand), uniq)
                    elif st['cjkRatio'] < 0.5:
                        bad = '要中文却几乎没出中文（中文只占 %.0f%%，出来的是假名/罗马音）—— 在硬凑一门不存在的语言' % (st['cjkRatio'] * 100)
                    elif nc > 200 and st['charDiv'] < 0.12:
                        bad = '整篇只有 %.0f%% 种字符（同一两个字刷屏，例如「啊啊啊啊」）—— 没有任何语义' % (st['charDiv'] * 100)
                    elif st['meanNoSpeech'] is not None and st['meanNoSpeech'] > 0.5:
                        bad = '模型自己判断这段基本不是语音（no_speech 均值 %.2f）' % st['meanNoSpeech']
                    elif st['meanLogprob'] is not None and st['meanLogprob'] < -1.2:
                        bad = '置信度过低（avg_logprob %.2f）' % st['meanLogprob']
                if cand and bad is None:
                    segs, used_vad, stats = cand, vad, st
                    break
                why.append('vad=%s ' % vad + (bad or '0 段'))
                if vad:
                    print('[retry] part%02d 不可用 → 换一档再试一次' % i, flush=True)
            if not segs:
                raise RuntimeError('不可转写（%s）—— 演唱 / 自创语言的歌词 / 纯音乐没有可转写的文字内容；'
                                   '这不是故障，重试也不会有稿子，不做文字素材' % '；'.join(why))
            obj = {'schema': 1, 'part': i, 'start': round(s, 3), 'end': round(e, 3),
                   'audioSha1': sha, 'model': a.model, 'vad': used_vad, 'elapsedSec': round(time.time() - t0, 1),
                   'asrStats': stats, 'segments': segs}
            with open(part, 'w', encoding='utf-8') as f:
                json.dump(obj, f, ensure_ascii=False, indent=1)
            done.append(i)
            print('[ok] part%02d %d 段 %.1fs' % (i, len(segs), obj['elapsedSec']), flush=True)
        except Exception as ex:
            failed.append({'part': i, 'reason': str(ex)})
            print('[fail] part%02d %s' % (i, ex), flush=True)
        finally:
            try:
                os.remove(wav)
            except OSError:
                pass

    summary = {'audioSec': round(total, 1), 'model': a.model, 'device': 'cpu', 'computeType': 'int8',
               'chunkMinutes': a.chunk_minutes, 'partsTotal': len(plan), 'partsDone': sorted(done),
               'partsFailed': failed}
    print('SUMMARY ' + json.dumps(summary, ensure_ascii=False))
    if not done:
        return 6
    return 7 if failed else 0


if __name__ == '__main__':
    sys.exit(main())