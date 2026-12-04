/**
 * Аудио для диктовки: декодирование, приведение к 16 кГц mono float32,
 * ограничение длительности и упаковка в тело запроса.
 *
 * Один путь на два источника:
 *   - запись с микрофона (MediaRecorder → Blob, обычно MP4/AAC или webm/opus);
 *   - вложенный с iPhone файл (M4A).
 *
 * Оба декодируются одним и тем же `AudioContext.decodeAudioData`, затем
 * `OfflineAudioContext` приводит их к 16 кГц. Так распознавание видит ровно
 * тот формат, который ждёт модель, независимо от того, чем шёл звук.
 */
import { MAX_PCM_BYTES, MAX_RECORDING_MS, PCM_SAMPLE_RATE } from './limits';

/** Сколько сэмплов должно получиться из длительности при 16 кГц. */
export const targetSampleCount = (seconds: number): number => {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;

  return Math.round(seconds * PCM_SAMPLE_RATE);
};

/**
 * Обрезать сэмплы до 60 секунд.
 *
 * Длительность считается по исходной частоте: у обрезанного массива она уже
 * не важна, важно не отдать модели больше 60 секунд.
 */
export const clampToMaxDuration = (
  samples: Float32Array,
  sampleRate: number,
): Float32Array => {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return samples;

  const maxSamples = Math.floor((MAX_RECORDING_MS / 1000) * sampleRate);

  return samples.length > maxSamples ? samples.slice(0, maxSamples) : samples;
};

/**
 * Тишина: пик ниже порога.
 *
 * Порог намеренно низкий (−46 dBFS): шум микрофона ноутбука не должен
 * выглядеть речью, а тихая речь не должна считаться тишиной — её распознаёт
 * модель, а не этот порог. Проверка нужна только чтобы не грузить модель и не
 * тратить минуту на запись без звука.
 */
export const SILENCE_PEAK = 0.005;

export const isSilent = (samples: Float32Array): boolean => {
  let peak = 0;

  for (let i = 0; i < samples.length; i++) {
    const value = Math.abs(samples[i]);
    if (value > peak) {
      peak = value;
      // Выше порога — уже не тишина; перебирать остальное незачем.
      if (peak > SILENCE_PEAK) return false;
    }
  }

  return true;
};

/** PCM float32 little-endian — ровно формат тела `/api/transcribe`. */
export const encodePcm = (samples: Float32Array): ArrayBuffer => {
  const buffer = new ArrayBuffer(samples.length * 4);
  const view = new DataView(buffer);

  for (let i = 0; i < samples.length; i++) {
    view.setFloat32(i * 4, samples[i], true);
  }

  return buffer;
};

/** Помещается ли число сэмплов в лимит тела. */
export const fitsPcmLimit = (sampleCount: number): boolean =>
  sampleCount * 4 <= MAX_PCM_BYTES;

/**
 * Декодировать аудиофайл (Blob) в PCM 16 кГц mono.
 *
 * `OfflineAudioContext` не требует разрешения на воспроизведение и не
 * воспроизводит звук: он рендерит ресемплинг быстрее реального времени.
 * Конструктор принимает готовую частоту выхода, поэтому моно и 16 кГц
 * получаются одним шагом — усреднение каналов делает сам Web Audio.
 */
export const decodeToPcm = async (file: Blob): Promise<Float32Array> => {
  const arrayBuffer = await file.arrayBuffer();

  const AudioContextCtor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;

  if (!AudioContextCtor) {
    throw new Error('Web Audio is not available');
  }

  const decodeContext = new AudioContextCtor();

  let decoded: AudioBuffer;

  try {
    decoded = await decodeContext.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    // Контекст нужен только для декодирования; устройство вывода не трогаем.
    await decodeContext.close().catch(() => undefined);
  }

  const clamped = clampToMaxDuration(decoded.getChannelData(0), decoded.sampleRate);

  const targetLength = Math.min(
    Math.max(1, Math.round((clamped.length / decoded.sampleRate) * PCM_SAMPLE_RATE)),
    Math.floor((MAX_RECORDING_MS / 1000) * PCM_SAMPLE_RATE),
  );

  const OfflineContext = window.OfflineAudioContext;

  if (!OfflineContext) {
    throw new Error('OfflineAudioContext is not available');
  }

  // Моно: 1 канал. Web Audio сам смешает каналы при подключении.
  const offline = new OfflineContext(1, targetLength, PCM_SAMPLE_RATE);

  const source = offline.createBufferSource();

  // Источник в моно-контексте: многоканальный буфер смешается в один канал.
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0);

  const rendered = await offline.startRendering();

  return rendered.getChannelData(0);
};
