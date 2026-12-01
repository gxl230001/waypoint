"""Backend computer vision for obstacle awareness.

Everything that runs a model lives here; the phone only captures frames and
turns the structured results into speech and haptics.

Modules:
    config       environment-driven settings (VisionConfig)
    classes      COCO labels and which of them matter to a pedestrian
    image_io     JPEG/PNG decoding and validation
    detector     YOLOX ONNX Runtime session, preprocessing, decoding, NMS
    tracking     per-session multi-object tracker (ByteTrack-style association)
    priority     walking-corridor heuristics: position, priority, path status
    analyzers    optional extra stages (depth, segmentation) behind one interface
    engine       loads models once, runs inference off the event loop
    session      per-client state (tracker, obstruction history)
"""
