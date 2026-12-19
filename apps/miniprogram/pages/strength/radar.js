// Use a fixed 600 × 500 drawing space so the grid and labels scale together.
function drawRadar(ctx, dimensions) {
  const axes = dimensions.map((_, i) => [Math.sin(i * Math.PI / 3), -Math.cos(i * Math.PI / 3)]);
  const point = (i, radius) => [300 + axes[i][0] * radius, 250 + axes[i][1] * radius];

  function path(points, color, width, fill) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const p of points.slice(1)) ctx.lineTo(...p);
    if (points.length > 2) ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  for (const radius of [160, 120, 80, 40]) {
    path(axes.map((_, i) => point(i, radius)), "#ced9c8", 1.8, radius === 160 ? "#f4f7ec" : null);
  }
  axes.forEach((_, i) => path([[300, 250], point(i, 160)], "#ced9c8", 1.8));

  const green = "#28704c";
  const scores = dimensions.map(({ score }, i) => score === null ? null : point(i, score * 1.6));
  if (scores.every(Boolean)) path(scores, green, 4, "rgba(75, 157, 100, .24)");
  else {
    // Leave a gap for each unscored axis. A point at the center would mean 0.
    scores.forEach((p, i) => {
      const next = scores[(i + 1) % scores.length];
      if (p && next) path([p, next], green, 4);
    });
  }

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  dimensions.forEach(({ label, score }, i) => {
    const p = scores[i];
    if (p) {
      ctx.beginPath();
      ctx.arc(...p, 7, 0, 2 * Math.PI);
      ctx.fillStyle = green;
      ctx.fill();
      ctx.strokeStyle = "#fffdf5";
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    const [x, y] = axes[i];
    ctx.font = "24px sans-serif";
    ctx.fillStyle = "#344d3c";
    ctx.fillText(label, 300 + x * 264, 235 + y * 214);
    ctx.font = "bold 29px sans-serif";
    ctx.fillStyle = score === null ? "#74816e" : green;
    ctx.fillText(score === null ? "—" : String(score), 300 + x * 264, 267 + y * 214);
  });
}

module.exports = { drawRadar };
