async function refresh() {
  const state = await chrome.runtime.sendMessage({ type: 'diagnostics' });
  const root = document.querySelector('#state');
  root.replaceChildren();
  function line(value) { const row = document.createElement('div'); row.textContent = value; root.append(row); }
  line(`主机预热：${state.ready}；浮层可见：${state.visible}`);
  for (const command of state.commands) line(`${command.name}：${command.shortcut || '未绑定'}`);
  line(`组件：${JSON.stringify(state.lastComponent)}`);
  line(`首帧：${JSON.stringify(state.lastPaint)}`);
  for (const timing of state.timings) {
    const samples = timing.samples || [];
    const gaps = samples.slice(1).map((sample, i) => sample.ms - samples[i].ms);
    const summary = {
      token: timing.token, browserPreparationMs: timing.browserPreparationMs,
      nativePreparationMs: timing.readyToShowMs, configuredTransitionMs: timing.transitionMs,
      actualTransitionMs: timing.elapsedMs, sampleCount: samples.length,
      largestFrameGapMs: gaps.length ? Math.max(...gaps) : null,
      firstAlpha: samples[0]?.alpha, lastAlpha: samples.at(-1)?.alpha,
      distinctAlphaValues: new Set(samples.map(sample => sample.alpha.toFixed(3))).size,
      distinctScaleValues: new Set(samples.map(sample => sample.scale?.toFixed(5))).size,
      firstScale: samples[0]?.scale, lastScale: samples.at(-1)?.scale,
      yTravel: samples.length ? samples.at(-1).y - samples[0].y : null
    };
    line(JSON.stringify(summary));
  }
}
document.querySelector('#refresh').addEventListener('click', refresh);
refresh();
