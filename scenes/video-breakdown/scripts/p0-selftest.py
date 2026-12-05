# -*- coding: utf-8 -*-
# P0 自检：证明 ASR 栈能跑通。只读 argv 里的音频，不动任何既有文件。
import os, sys, time, json

HERE = os.path.dirname(os.path.abspath(__file__))
SCENE = os.path.dirname(HERE)
ENV = os.path.join(SCENE, '环境')

# ★ 必须在 import 之前设：镜像、缓存落本项目、禁用 xet、临时文件不落 %TEMP%
os.environ['HF_ENDPOINT'] = 'https://hf-mirror.com'
os.environ['HF_HOME'] = os.path.join(ENV, '.hf-cache')
os.environ['HF_HUB_DISABLE_XET'] = '1'
os.environ['TMP'] = os.path.join(ENV, 'tmp')
os.environ['TEMP'] = os.environ['TMP']

from faster_whisper import WhisperModel

wav = sys.argv[1]
model_size = sys.argv[2] if len(sys.argv) > 2 else 'small'

# 优先用本地模型目录（ModelScope 下的，不依赖 HF 缓存布局）；没有才回落到按名字下载
LOCAL = os.path.join(ENV, '模型', 'faster-whisper-%s' % model_size)
if os.path.exists(os.path.join(LOCAL, 'model.bin')):
    model_ref = LOCAL
else:
    model_ref = model_size

print('[1/2] 载入模型 %s ...' % model_ref, flush=True)
t0 = time.time()
model = WhisperModel(model_ref, device='cpu', compute_type='int8')
load_s = time.time() - t0
print('[2/2] 转写 %s ...' % os.path.basename(wav), flush=True)
t1 = time.time()
segments, info = model.transcribe(wav, language='zh', beam_size=5, vad_filter=True)
text = ''.join(s.text for s in segments).strip()
asr_s = time.time() - t1
out = {
    'model': model_size,
    'load_s': round(load_s, 1),
    'audio_s': round(info.duration, 1),
    'asr_s': round(asr_s, 1),
    'rtf': round(asr_s / info.duration, 3) if info.duration else None,
    'chars': len(text),
    'text': text,
}
print('RESULT ' + json.dumps(out, ensure_ascii=False))