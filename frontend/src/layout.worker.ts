import { createWorkerStep } from './layout';
import type { LayoutRequest } from './layout';

const step = createWorkerStep();
self.onmessage = ({ data }: MessageEvent<LayoutRequest>) => {
  const result = step(data);
  self.postMessage(result, { transfer: [result.state.buffer] });
};
