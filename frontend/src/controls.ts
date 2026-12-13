import './controls.css';
import '@ui-sdk/web/segmented-control';
import '@ui-sdk/web/slider';
import type { UiSliderElement } from '@ui-sdk/web/slider';
import '@ui-sdk/web/toolbar';
import type { AnimationController, ProgressCallback } from './animation';

export function bindControls(
  animation: AnimationController,
  clearFilter: () => void,
  changeMode: (snapshot: boolean) => Promise<void>,
) {
  const controls = document.getElementById('controls')!;
  const mode = controls.querySelector('ui-segmented-control')!;
  const play = document.getElementById('play-btn')!;
  const hint = document.getElementById('play-hint')!;
  const timeline = controls.querySelector<UiSliderElement>('#progress-wrap')!;
  const speed = controls.querySelector<UiSliderElement>('#speed-slider')!;
  const speedValue = document.getElementById('speed-value')!;
  const counter = document.getElementById('commit-counter')!;
  const date = document.getElementById('date-display')!;
  const total = animation.getTotalCommits().toLocaleString();
  let seekFrame: number | undefined;

  function updatePlayButton() {
    const playing = animation.getIsPlaying();
    const label = playing ? 'Pause' : 'Play';
    if (play.hasAttribute('data-playing') === playing) return;
    play.toggleAttribute('data-playing', playing);
    play.setAttribute('aria-label', label);
    play.title = `${ label } (Space)`;
  }

  function togglePlay() {
    hint.classList.add('hidden');
    clearFilter();
    animation.togglePlay();
    updatePlayButton();
  }

  function cancelSeek() {
    if (seekFrame !== undefined) cancelAnimationFrame(seekFrame);
    seekFrame = undefined;
  }

  function updateRange() {
    timeline.max = Math.max(1, animation.getTotalDays());
  }

  const updateProgress: ProgressCallback = (day, _days, commits, _total, dateLabel) => {
    if (seekFrame === undefined && timeline.value !== day) timeline.value = day;
    if (day > 0) hint.classList.add('hidden');
    counter.textContent = `${ commits.toLocaleString() } / ${ total }`;
    date.textContent = dateLabel ? new Date(dateLabel + 'T00:00:00').toLocaleDateString() : '';
    updatePlayButton();
  };

  // Coalesce pointer movement into one graph rebuild per frame, always using
  // the most recent target. Setting the SDK slider from playback is silent.
  timeline.addEventListener('valuechange', (event) => {
    const day = Number(event.detail.value);
    cancelSeek();
    seekFrame = requestAnimationFrame(() => {
      seekFrame = undefined;
      animation.seekTo(day);
    });
  });
  speed.addEventListener('valuechange', (event) => {
    animation.setSpeed(Number(event.detail.value));
    speedValue.textContent = `${ animation.getSpeed() }×`;
  });
  mode.addEventListener('valuechange', async (event) => {
    cancelSeek();
    const snapshot = event.detail.value === 'snapshot';
    controls.classList.toggle('snapshot', snapshot);
    hint.classList.toggle('hidden', snapshot);
    animation.stop();
    if (snapshot) counter.textContent = `${ total } commits`;
    // Keep keyboard focus on the selected item while the snapshot loads.
    mode.readOnly = true;
    try {
      await changeMode(snapshot);
    } finally {
      mode.readOnly = false;
    }
  });

  play.addEventListener('click', togglePlay);
  hint.addEventListener('click', togglePlay);
  document.getElementById('stop-btn')!.addEventListener('click', () => {
    cancelSeek();
    animation.stop();
  });
  document.getElementById('step-back-btn')!.addEventListener('click', () => animation.stepBackward());
  document.getElementById('step-fwd-btn')!.addEventListener('click', () => animation.stepForward());

  document.addEventListener('keydown', (event) => {
    // Let the focused toolbar, segmented control, sliders and legend own their keys.
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
        controls.inert || mode.value !== 'animate' || event.target !== document.body) return;
    switch (event.code) {
      case 'Space':
        event.preventDefault();
        if (!event.repeat) togglePlay();
        break;
      case 'ArrowRight':
        event.preventDefault();
        animation.stepForward();
        break;
      case 'ArrowLeft':
        event.preventDefault();
        animation.stepBackward();
        break;
    }
  });

  controls.inert = false;
  hint.classList.remove('hidden');
  counter.textContent = `0 / ${ total }`;
  updateRange();
  return { updateProgress, updateRange };
}
