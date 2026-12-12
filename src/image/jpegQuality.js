const LARGE_JPEG_PIXEL_THRESHOLD = 6_000_000;

/** @param {number} pixels */
function getJpegQuality(pixels) {
    return pixels >= LARGE_JPEG_PIXEL_THRESHOLD ? 0.6 : 0.7;
}

module.exports = { getJpegQuality, LARGE_JPEG_PIXEL_THRESHOLD };
