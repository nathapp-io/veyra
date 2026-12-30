"""Pinned ComfyUI graphs for versioned Wan image-to-video profiles.

The default workflow is a fixed preset: three pinned model files, one 480 x 832
still animated for 49 frames at 24 fps and 20 sampler steps. Only the seed, the
creator's direction and the job identity of one deliberate attempt vary, so a
render is reproducible from the stored job metadata alone. Any change to a
model file, a sampler setting, a dimension or an output format is a new
versioned profile. WORKFLOW_VERSION is the claim protocol shared by these profiles.

The preset is written from the documented workflow constants rather than
adapted from a template file, so no third-party template attribution or MIT
notice is carried here.
"""

from __future__ import annotations

# The literal workflow name and revision the API stores on every motion job.
WORKFLOW = "wan22-i2v-v1"
WORKFLOW_VERSION = 1
SHIFT_TRIAL = "wan22-5b-shift5-v1"
DUAL = "wan22-a14b-v1"
PROFILES = (WORKFLOW, SHIFT_TRIAL, DUAL)

# The three pinned model files of the preset.
UNET_NAME = "wan2.2_ti2v_5B_fp16.safetensors"
CLIP_NAME = "umt5_xxl_fp8_e4m3fn_scaled.safetensors"
VAE_NAME = "wan2.2_vae.safetensors"

# The fixed size, length and rate a candidate clip must come back as.
WIDTH = 480
HEIGHT = 832
FRAMES = 49
BATCH_SIZE = 1
FPS = 24

# The sampler preset: 20 steps, CFG 5, uni_pc, simple, no partial denoise.
STEPS = 20
CFG = 5
SAMPLER = "uni_pc"
SCHEDULER = "simple"
DENOISE = 1
SHIFT = 8

# The negative text is fixed: it is never taken from creator input.
NEGATIVE_TEXT = (
    "frozen shot, warped geometry, duplicate objects, subtitles, watermarks, jump cuts"
)

# The node ids the worker pins when it reads the history of one prompt.
UNET_NODE = "1"
CLIP_NODE = "2"
VAE_NODE = "3"
POSITIVE_NODE = "4"
NEGATIVE_NODE = "5"
LOAD_IMAGE_NODE = "6"
LATENT_NODE = "7"
SHIFT_NODE = "8"
SAMPLER_NODE = "9"
DECODE_NODE = "10"
CREATE_VIDEO_NODE = "11"
SAVE_VIDEO_NODE = "12"

# ComfyUI writes SaveVideo outputs under this subfolder of its output directory.
OUTPUT_SUBFOLDER = "video/veyra"


def image_name(job_id: str) -> str:
    """The one upload name of a job's sanitized still, also its LoadImage input."""
    return f"veyra-{job_id}.png"


def output_prefix(job_id: str) -> str:
    """The SaveVideo filename prefix of a job: video/veyra/<job>."""
    return f"{OUTPUT_SUBFOLDER}/{job_id}"


def prompt_graph(
    job_id: str, direction: str, seed: int, workflow: str = WORKFLOW
) -> dict[str, object]:
    """The complete prompt graph of one job, built from the pinned constants.

    The pinned VAE feeds both the image-to-video latent and the decoder, the
    pinned text encoder feeds both text encodes, the uploaded still is the
    latent's start image and the shifted model and the latent both reach the
    sampler.
    """
    if workflow not in PROFILES:
        raise ValueError("Unknown motion workflow")
    nodes: dict[str, object] = {
        UNET_NODE: {
            "class_type": "UNETLoader",
            "inputs": {"unet_name": UNET_NAME, "weight_dtype": "default"},
        },
        CLIP_NODE: {
            "class_type": "CLIPLoader",
            "inputs": {"clip_name": CLIP_NAME, "type": "wan", "device": "default"},
        },
        VAE_NODE: {
            "class_type": "VAELoader",
            "inputs": {"vae_name": VAE_NAME},
        },
        POSITIVE_NODE: {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": direction, "clip": [CLIP_NODE, 0]},
        },
        NEGATIVE_NODE: {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": NEGATIVE_TEXT, "clip": [CLIP_NODE, 0]},
        },
        LOAD_IMAGE_NODE: {
            "class_type": "LoadImage",
            "inputs": {"image": image_name(job_id)},
        },
        LATENT_NODE: {
            "class_type": "Wan22ImageToVideoLatent",
            "inputs": {
                "vae": [VAE_NODE, 0],
                "start_image": [LOAD_IMAGE_NODE, 0],
                "width": WIDTH,
                "height": HEIGHT,
                "length": FRAMES,
                "batch_size": BATCH_SIZE,
            },
        },
        SHIFT_NODE: {
            "class_type": "ModelSamplingSD3",
            "inputs": {"model": [UNET_NODE, 0], "shift": 5 if workflow == SHIFT_TRIAL else SHIFT},
        },
        SAMPLER_NODE: {
            "class_type": "KSampler",
            "inputs": {
                "model": [SHIFT_NODE, 0],
                "positive": [POSITIVE_NODE, 0],
                "negative": [NEGATIVE_NODE, 0],
                "latent_image": [LATENT_NODE, 0],
                "seed": seed,
                "steps": STEPS,
                "cfg": CFG,
                "sampler_name": SAMPLER,
                "scheduler": SCHEDULER,
                "denoise": DENOISE,
            },
        },
        DECODE_NODE: {
            "class_type": "VAEDecode",
            "inputs": {"samples": [SAMPLER_NODE, 0], "vae": [VAE_NODE, 0]},
        },
        CREATE_VIDEO_NODE: {
            "class_type": "CreateVideo",
            "inputs": {"images": [DECODE_NODE, 0], "fps": FPS},
        },
        SAVE_VIDEO_NODE: {
            "class_type": "SaveVideo",
            "inputs": {
                "video": [CREATE_VIDEO_NODE, 0],
                "filename_prefix": output_prefix(job_id),
                "format": "mp4",
                "codec": "h264",
            },
        },
    }
    if workflow == DUAL:
        _dual_sampler(nodes, seed)
    return nodes


def _dual_sampler(nodes: dict[str, object], seed: int) -> None:
    """Switch from the high-noise expert to the low-noise expert halfway."""
    nodes[VAE_NODE] = {
        "class_type": "VAELoader",
        "inputs": {"vae_name": "wan_2.1_vae.safetensors"},
    }
    nodes[LATENT_NODE] = {
        "class_type": "WanImageToVideo",
        "inputs": {
            "positive": [POSITIVE_NODE, 0], "negative": [NEGATIVE_NODE, 0],
            "vae": [VAE_NODE, 0], "start_image": [LOAD_IMAGE_NODE, 0],
            "width": WIDTH, "height": HEIGHT, "length": FRAMES, "batch_size": 1,
        },
    }
    for high, loader, shift, sampler in (
        (True, UNET_NODE, SHIFT_NODE, "15"),
        (False, "13", "14", SAMPLER_NODE),
    ):
        stage = "high" if high else "low"
        nodes[loader] = {
            "class_type": "UNETLoader",
            "inputs": {
                "unet_name": f"wan2.2_i2v_{stage}_noise_14B_fp8_scaled.safetensors",
                "weight_dtype": "default",
            },
        }
        nodes[shift] = {
            "class_type": "ModelSamplingSD3",
            "inputs": {"model": [loader, 0], "shift": 5},
        }
        nodes[sampler] = {
            "class_type": "KSamplerAdvanced",
            "inputs": {
                "model": [shift, 0], "positive": [LATENT_NODE, 0],
                "negative": [LATENT_NODE, 1],
                "latent_image": [LATENT_NODE, 2] if high else ["15", 0],
                "noise_seed": seed, "steps": 20, "cfg": 3.5,
                "sampler_name": "euler", "scheduler": "simple",
                "start_at_step": 0 if high else 10,
                "end_at_step": 10 if high else 20,
                "add_noise": "enable" if high else "disable",
                "return_with_leftover_noise": "enable" if high else "disable",
            },
        }
