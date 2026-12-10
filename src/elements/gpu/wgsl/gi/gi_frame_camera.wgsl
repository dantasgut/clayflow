// Os parâmetros da iluminação global do quadro com a câmera ativa (spec 042): as cascatas em volta dela.
// Requer: gi_frame, cameras, active_camera.

@compute @workgroup_size(1)
fn gi_frame_camera_main() {
    gi_frame_write(cameras[active_camera.slot].block.xyz, cameras[active_camera.slot].origin.xyz,
        cameras[active_camera.slot].position.xyz);
}
