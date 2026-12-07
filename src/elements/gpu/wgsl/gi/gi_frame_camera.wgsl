// Os parâmetros da iluminação global do quadro com a câmera ativa (spec 042): as cascatas em volta dela.
// Requer: gi_frame, cameras, active_camera.

@compute @workgroup_size(1)
fn gi_frame_camera_main() {
    let cam = cameras[active_camera.slot];
    gi_frame_write(block_absolute(cam.block.xyz, cam.origin.xyz));
}
