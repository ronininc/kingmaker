#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/mem.h>
#include <libswscale/swscale.h>

enum { WIDTH = 320, HEIGHT = 180, FRAME_LIMIT = 5, SAMPLE_SECONDS = 15 };

static int read_input(void *context, uint8_t *bytes, int size) {
    FILE *input = context;
    size_t count = fread(bytes, 1, size, input);
    if (count) return (int)count;
    return ferror(input) ? AVERROR(EIO) : AVERROR_EOF;
}

static int64_t seek_input(void *context, int64_t offset, int whence) {
    FILE *input = context;
    whence &= ~AVSEEK_FORCE;
    if (whence == AVSEEK_SIZE) {
        off_t pos = ftello(input);
        if (pos < 0 || fseeko(input, 0, SEEK_END)) return AVERROR(EIO);
        off_t size = ftello(input);
        return fseeko(input, pos, SEEK_SET) || size < 0 ? AVERROR(EIO) : size;
    }
    if (whence != SEEK_SET && whence != SEEK_CUR && whence != SEEK_END) return AVERROR(EINVAL);
    if (fseeko(input, offset, whence)) return AVERROR(EIO);
    off_t pos = ftello(input);
    return pos < 0 ? AVERROR(EIO) : pos;
}

static int refuse_external_io(AVFormatContext *ctx, AVIOContext **io, const char *url,
                              int flags, AVDictionary **opts) {
    (void)ctx; (void)io; (void)url; (void)flags; (void)opts;
    return AVERROR(EPERM);
}

static int emit(FILE *output, AVFrame *frame, struct SwsContext **scale, AVFrame *rgb) {
    if (frame->width < 1 || frame->height < 1 || frame->width > 4096 || frame->height > 4096)
        return -1;
    *scale = sws_getCachedContext(*scale, frame->width, frame->height, frame->format,
                                  WIDTH, HEIGHT, AV_PIX_FMT_RGB24, SWS_BILINEAR, NULL, NULL, NULL);
    if (!*scale || sws_scale(*scale, (const uint8_t *const *)frame->data, frame->linesize,
                             0, frame->height, rgb->data, rgb->linesize) != HEIGHT)
        return -1;
    if (fputs("P6\n320 180\n255\n", output) < 0) return -1;
    for (int y = 0; y < HEIGHT; y++)
        if (fwrite(rgb->data[0] + y * rgb->linesize[0], 1, WIDTH * 3, output) != WIDTH * 3)
            return -1;
    return 0;
}

int main(int argc, char **argv) {
    if (argc != 3) return 2;
    av_log_set_level(AV_LOG_ERROR);
    FILE *input = fopen(argv[1], "rb"), *output = NULL;
    AVFormatContext *format = avformat_alloc_context();
    AVIOContext *io = NULL;
    AVCodecContext *codec = NULL;
    AVFrame *frame = av_frame_alloc(), *rgb = av_frame_alloc();
    AVPacket *packet = av_packet_alloc();
    struct SwsContext *scale = NULL;
    int result = 1, frames = 0;
    if (!input || !format || !frame || !rgb || !packet) goto done;
    uint8_t *buffer = av_malloc(32768);
    if (!buffer) goto done;
    io = avio_alloc_context(buffer, 32768, 0, input, read_input, NULL, seek_input);
    if (!io) { av_free(buffer); goto done; }
    format->pb = io;
    format->flags |= AVFMT_FLAG_CUSTOM_IO;
    format->io_open = refuse_external_io;
    const AVInputFormat *mov = av_find_input_format("mov");
    if (!mov || avformat_open_input(&format, NULL, mov, NULL) < 0 || format->nb_streams > 32 || avformat_find_stream_info(format, NULL) < 0 ||
        format->duration < 1 || format->duration > INT64_C(900) * AV_TIME_BASE)
        goto done;
    int index = av_find_best_stream(format, AVMEDIA_TYPE_VIDEO, -1, -1, NULL, 0);
    if (index < 0) goto done;
    AVStream *video = format->streams[index];
    if (video->codecpar->codec_id != AV_CODEC_ID_AV1) goto done;
    const AVCodec *decoder = avcodec_find_decoder_by_name("libdav1d");
    if (!decoder || !(codec = avcodec_alloc_context3(decoder)) ||
        avcodec_parameters_to_context(codec, video->codecpar) < 0) goto done;
    codec->thread_count = 1;
    codec->max_pixels = 4096 * 4096;
    if (avcodec_open2(codec, decoder, NULL) < 0) goto done;
    rgb->format = AV_PIX_FMT_RGB24;
    rgb->width = WIDTH;
    rgb->height = HEIGHT;
    if (av_frame_get_buffer(rgb, 32) < 0 || !(output = fopen(argv[2], "wb"))) goto done;

    int64_t sample = video->start_time == AV_NOPTS_VALUE ? 0 : video->start_time;
    const int64_t spacing = av_rescale_q(SAMPLE_SECONDS, (AVRational){1, 1}, video->time_base);
    if (spacing < 1 || spacing > INT64_MAX / FRAME_LIMIT || sample > INT64_MAX - spacing * (int64_t)FRAME_LIMIT) goto done;
    int read_status;
    while (frames < FRAME_LIMIT) {
        read_status = av_read_frame(format, packet);
        if (read_status < 0 && read_status != AVERROR_EOF) goto done;
        if (read_status >= 0 && packet->stream_index != index) {
            av_packet_unref(packet);
            continue;
        }
        int sent = avcodec_send_packet(codec, read_status == AVERROR_EOF ? NULL : packet);
        av_packet_unref(packet);
        if (sent < 0) goto done;
        int received;
        while (frames < FRAME_LIMIT && (received = avcodec_receive_frame(codec, frame)) >= 0) {
            if (frame->best_effort_timestamp != AV_NOPTS_VALUE && frame->best_effort_timestamp >= sample) {
                if (emit(output, frame, &scale, rgb) < 0) goto done;
                sample += spacing;
                frames++;
            }
            av_frame_unref(frame);
        }
        if (frames == FRAME_LIMIT || read_status == AVERROR_EOF) break;
        if (received != AVERROR(EAGAIN)) goto done;
    }
    if (frames && fflush(output) == 0) result = 0;
done:
    sws_freeContext(scale);
    av_packet_free(&packet);
    av_frame_free(&rgb);
    av_frame_free(&frame);
    avcodec_free_context(&codec);
    avformat_close_input(&format);
    if (io) av_freep(&io->buffer);
    avio_context_free(&io);
    if (input) fclose(input);
    if (output && fclose(output)) result = 1;
    return result;
}
