// Phone photos are often several megabytes. Redraw as a JPEG that stays readable and
// fits the private-upload limit; this also drops location data from the photo.
const MAX_SIDE = 1800;
const MAX_LENGTH = 2700000;

export async function compressIdImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    try { await image.decode(); } catch { throw new Error("לא ניתן לקרוא את התמונה. יש לבחור JPG או PNG."); }
    const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.88, 0.75, 0.6]) {
      const data = canvas.toDataURL("image/jpeg", quality);
      if (data.length <= MAX_LENGTH) return data;
    }
    throw new Error("התמונה גדולה מדי");
  } finally {
    URL.revokeObjectURL(url);
  }
}
