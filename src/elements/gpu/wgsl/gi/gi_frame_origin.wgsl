// Os parâmetros da iluminação global do quadro sem câmera (spec 042): as cascatas em volta da origem (ou do centro da
// autoria). Requer: gi_frame.

@compute @workgroup_size(1)
fn gi_frame_origin_main() {
    gi_frame_write(vec3i(0), vec3f(0.0), vec3f(0.0));
}
