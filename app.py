"""
Helio - solar panel defect checker.
Serves the web UI and a small JSON API around the Keras model from the notebook.

Run:  python app.py      then open  http://127.0.0.1:5000
"""
import base64
import io
import os
from pathlib import Path

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")

import numpy as np
from flask import Flask, jsonify, render_template, request
from PIL import Image, ImageOps, UnidentifiedImageError

import tensorflow as tf

BASE = Path(__file__).resolve().parent
MODEL_DIR = BASE / "model"
IMG_SIZE = (224, 224)  # same as IMAGE_HEIGHT / IMAGE_WIDTH in the notebook

# Used only if class_names.txt is missing. Keras sorts folder names alphabetically.
FALLBACK_CLASSES = [
    "Bird-drop", "Clean", "Dusty", "Electrical-damage", "Physical-Damage", "Snow-Covered",
]

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 12 * 1024 * 1024

STATE = {"model": None, "classes": [], "labels_from_file": False, "model_file": None, "error": None}


# ---------------------------------------------------------------- model loading
def find_model_file():
    for name in ("my_model1.keras", "my_model.keras"):
        p = MODEL_DIR / name
        if p.exists():
            return p
    others = sorted(MODEL_DIR.glob("*.keras")) + sorted(MODEL_DIR.glob("*.h5"))
    return others[0] if others else None


def load_classes(n_outputs):
    f = MODEL_DIR / "class_names.txt"
    if f.exists():
        names = [l.strip() for l in f.read_text(encoding="utf-8").splitlines() if l.strip()]
        if len(names) == n_outputs:
            return names, True
    if len(FALLBACK_CLASSES) == n_outputs:
        return list(FALLBACK_CLASSES), False
    return [f"Class {i}" for i in range(n_outputs)], False


def load_model():
    path = find_model_file()
    if path is None:
        STATE["error"] = "missing"
        return
    try:
        model = tf.keras.models.load_model(path, compile=False)
        n_out = model.output_shape[-1]
        STATE["classes"], STATE["labels_from_file"] = load_classes(n_out)
        STATE["model"] = model
        STATE["model_file"] = path.name
        STATE["error"] = None
        # warm-up so the first real scan is fast
        model(np.zeros((1, *IMG_SIZE, 3), dtype="float32"), training=False)
    except Exception as exc:  # noqa: BLE001
        STATE["error"] = f"load_failed: {exc}"
        STATE["model"] = None


# ---------------------------------------------------------------- inference
def preprocess(pil_img):
    """Mirror image_dataset_from_directory: RGB, bilinear resize to 224x224, raw 0-255 floats.
    (EfficientNetB0 in Keras rescales internally, so no /255 here.)"""
    arr = np.asarray(pil_img.convert("RGB"), dtype="float32")
    arr = tf.image.resize(arr, IMG_SIZE, method="bilinear").numpy()
    return arr[None, ...]


def find_backbone(model):
    """The nested EfficientNet/MobileNet sub-model (the one that shrinks the image to a feature map)."""
    found = (None, None)
    for i, layer in enumerate(model.layers):
        if isinstance(layer, tf.keras.Model):
            shape = layer.output_shape
            if len(shape) == 4 and shape[1] is not None and shape[1] < IMG_SIZE[0]:
                found = (i, layer)
    return found


def grad_cam(model, x, class_idx):
    idx, backbone = find_backbone(model)
    if backbone is None:
        return None
    # Skip the random augmentation layers, but keep any fixed scaling that sits before the backbone.
    pre = [l for l in model.layers[:idx]
           if isinstance(l, (tf.keras.layers.Rescaling, tf.keras.layers.Normalization))]
    inp = tf.convert_to_tensor(x)
    for layer in pre:
        inp = layer(inp)
    with tf.GradientTape() as tape:
        feats = backbone(inp, training=False)
        tape.watch(feats)
        y = feats
        for layer in model.layers[idx + 1:]:
            y = layer(y, training=False)
        score = y[:, class_idx]
    grads = tape.gradient(score, feats)
    if grads is None:
        return None
    weights = tf.reduce_mean(grads, axis=(1, 2), keepdims=True)
    cam = tf.nn.relu(tf.reduce_sum(weights * feats, axis=-1))[0].numpy()
    if cam.max() <= 1e-8:
        return None
    return cam / cam.max()


def heatmap_png(cam, size=448):
    """Transparent PNG: yellow -> red, more opaque where the model paid more attention."""
    h8 = Image.fromarray((cam * 255).astype("uint8")).resize((size, size), Image.BICUBIC)
    h = np.asarray(h8, dtype="float32") / 255.0
    r = np.full_like(h, 255.0)
    g = 215.0 - 175.0 * h
    b = 40.0 + 60.0 * h
    a = np.clip((h - 0.15) / 0.85, 0, 1) ** 0.9 * 235
    rgba = np.stack([r, g, b, a], axis=-1).astype("uint8")
    buf = io.BytesIO()
    Image.fromarray(rgba, "RGBA").save(buf, "PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


# ---------------------------------------------------------------- routes
@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/status")
def status():
    ready = STATE["model"] is not None
    return jsonify(
        ready=ready,
        error=None if ready else STATE["error"],
        classes=STATE["classes"],
        labels_from_file=STATE["labels_from_file"],
        model_file=STATE["model_file"],
    )


@app.post("/api/predict")
def predict():
    if STATE["model"] is None:
        load_model()  # picks the file up if it was added while the server was running
    if STATE["model"] is None:
        return jsonify(error="model_missing",
                       message="No model found yet. Put my_model1.keras in the model/ folder."), 503

    f = request.files.get("image")
    if f is None:
        return jsonify(error="no_image", message="No image was sent."), 400
    try:
        pil = ImageOps.exif_transpose(Image.open(f.stream))
        pil.load()
    except (UnidentifiedImageError, OSError):
        return jsonify(error="bad_image", message="That file isn't an image we can read. Try a JPG or PNG."), 400

    x = preprocess(pil)
    probs = STATE["model"](x, training=False).numpy()[0]
    order = np.argsort(probs)[::-1]
    classes = STATE["classes"]
    top = int(order[0])

    heat = None
    try:
        cam = grad_cam(STATE["model"], x, top)
        if cam is not None:
            heat = heatmap_png(cam)
    except Exception:  # noqa: BLE001 - heatmap is a bonus; never fail the scan because of it
        heat = None

    return jsonify(
        label=classes[top],
        confidence=float(probs[top]),
        scores=[{"label": classes[int(i)], "p": float(probs[int(i)])} for i in order],
        heatmap=heat,
    )


@app.errorhandler(413)
def too_large(_):
    return jsonify(error="too_large", message="That image is over 12 MB. Try a smaller one."), 413


if __name__ == "__main__":
    load_model()
    if STATE["model"] is None:
        print("\n  No model loaded yet (%s). The site will still open; add the file to model/ and scan again.\n"
              % (STATE["error"] or "missing"))
    else:
        print(f"\n  Loaded {STATE['model_file']} with classes: {STATE['classes']}\n")
    app.run(host="127.0.0.1", port=5000, debug=False)
