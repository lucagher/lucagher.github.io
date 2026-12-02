(() => {
  const valence = document.getElementById('affect-valence');
  const arousal = document.getElementById('affect-arousal');
  const valenceValue = document.getElementById('affect-valence-value');
  const arousalValue = document.getElementById('affect-arousal-value');
  const prediction = document.getElementById('affect-predicted');
  const gap = document.getElementById('affect-gap');
  const distance = document.getElementById('affect-distance');

  function updatePlot() {
    const v = valence.valueAsNumber;
    const a = arousal.valueAsNumber;
    const x = 195 + 138 * v;
    const y = 195 - 138 * a;
    prediction.setAttribute('cx', x);
    prediction.setAttribute('cy', y);
    gap.setAttribute('x2', x);
    gap.setAttribute('y2', y);
    valenceValue.value = v.toFixed(2);
    arousalValue.value = a.toFixed(2);
    distance.value = Math.hypot(v - 0.5, a - 0.65).toFixed(3);
  }

  valence.addEventListener('input', updatePlot);
  arousal.addEventListener('input', updatePlot);
  updatePlot();
})();
