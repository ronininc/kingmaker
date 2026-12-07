#include <llama.h>
#include <chrono>
#include <gguf.h>
#include <ggml-backend.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <fstream>
#include <iostream>
#include <map>
#include <sstream>
#include <stdexcept>
#include <vector>

struct Slot {
    std::string path;
    size_t offset;
    size_t size;
};

struct WorkingSet {
    std::map<std::string, Slot> slots;
    std::vector<std::pair<void *, size_t>> mappings;
    bool failed = false;
};

static void place_tensor(ggml_tensor * tensor, void * userdata) {
    auto & set = *static_cast<WorkingSet *>(userdata);
    const std::string name = ggml_get_name(tensor);
    const auto it = set.slots.find(name);
    if (it == set.slots.end() || it->second.size != ggml_nbytes(tensor)) {
        std::cerr << "Rejected tensor slot: " << name << '\n';
        set.failed = true;
        return;
    }
    const auto & slot = it->second;
    const size_t page = getpagesize();
    const size_t start = slot.offset / page * page;
    const size_t padding = slot.offset - start;
    const size_t length = padding + slot.size;
    const int file = open(slot.path.c_str(), O_RDONLY | O_NOFOLLOW);
    struct stat info {};
    if (file < 0 || fstat(file, &info) != 0 || !S_ISREG(info.st_mode)
        || slot.offset > static_cast<size_t>(info.st_size)
        || slot.size > static_cast<size_t>(info.st_size) - slot.offset) {
        if (file >= 0) close(file);
        std::cerr << "Invalid tier extent for tensor " << name << '\n';
        set.failed = true;
        return;
    }
    void * mapping = mmap(nullptr, length, PROT_READ, MAP_PRIVATE, file, start);
    close(file);
    if (mapping == MAP_FAILED) {
        set.failed = true;
        return;
    }
    set.mappings.emplace_back(mapping, length);
    tensor->data = static_cast<char *>(mapping) + padding;
    std::cerr << "JEV_SLOT " << name << ' ' << slot.size << '\n';
}

static int run(const char * header, const char * slots, int max_tokens, int context, int threads, const std::string & style, const std::string & policy) {
    WorkingSet set;
    std::ifstream table(slots);
    std::string row;
    while (std::getline(table, row)) {
        std::istringstream columns(row);
        std::string name, path, offset, size;
        if (!std::getline(columns, name, '\t') || !std::getline(columns, path, '\t')
            || !std::getline(columns, offset, '\t') || !std::getline(columns, size)) return 2;
        if (!set.slots.emplace(name, Slot{path, std::stoull(offset), std::stoull(size)}).second) return 2;
    }
    if (set.slots.empty() || max_tokens < 1 || max_tokens > 768 || context < 128 || context > 2048 || threads < 1 || threads > 8) return 2;
    std::ifstream metadata_file(header, std::ios::binary);
    const std::vector<char> metadata_bytes((std::istreambuf_iterator<char>(metadata_file)), {});
    auto * metadata = gguf_init_from_buffer(metadata_bytes.data(), metadata_bytes.size(), {true, nullptr});
    if (!metadata) return 3;
    // The pinned converter pads the absent fourth multimodal RoPE dimension with zero.
    const char * rope_key = "qwen35.rope.dimension_sections";
    const auto rope_id = gguf_find_key(metadata, rope_key);
    if (rope_id >= 0 && gguf_get_kv_type(metadata, rope_id) == GGUF_TYPE_ARRAY
        && gguf_get_arr_n(metadata, rope_id) == 3) {
        const auto type = gguf_get_arr_type(metadata, rope_id);
        if (type == GGUF_TYPE_INT32 || type == GGUF_TYPE_UINT32) {
            uint32_t sections[4] {};
            const auto * source = static_cast<const uint32_t *>(gguf_get_arr_data(metadata, rope_id));
            for (size_t i = 0; i < 3; ++i) sections[i] = source[i];
            gguf_set_arr_data(metadata, rope_key, type, sections, 4);
            std::cerr << "JEV_TRANSLATION qwen35.rope.dimension_sections append-zero\n";
        }
    }
    ggml_backend_load_all();
    llama_backend_init();
    auto model_params = llama_model_default_params();
    ggml_backend_dev_t devices[] = {nullptr};
    model_params.devices = devices;
    model_params.n_gpu_layers = 0;
    model_params.use_extra_bufts = false;
    auto * model = llama_model_init_from_user(metadata, place_tensor, &set, model_params);
    if (!model || set.failed) return 4;

    auto params = llama_context_default_params();
    params.n_ctx = context;
    params.n_batch = context;
    params.n_ubatch = 128;
    params.n_threads = threads;
    params.n_threads_batch = threads;
    params.offload_kqv = false;
    params.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_ENABLED;
    params.type_k = GGML_TYPE_Q8_0;
    params.type_v = GGML_TYPE_Q8_0;
    auto * ctx = llama_init_from_model(model, params);
    if (!ctx) return 5;
    const auto * vocab = llama_model_get_vocab(model);
    std::string prompt((std::istreambuf_iterator<char>(std::cin)), {});
    if (style != "raw") {
        for (const auto marker : {"<|", "<turn|>", "<think>", "</think>"}) {
            if (prompt.find(marker) != std::string::npos) return 9;
        }
        if (style == "gemma") {
            prompt = "<|turn>user\n" + prompt + "<turn|>\n<|turn>model\n";
        } else if (style == "granite") {
            prompt = "<|start_of_role|>user<|end_of_role|>" + prompt +
                "<|end_of_text|>\n<|start_of_role|>assistant<|end_of_role|>";
        } else if (style == "chatml" || style == "qwen-no-think" || style == "qwen-think") {
            prompt = "<|im_start|>user\n" + prompt + "<|im_end|>\n<|im_start|>assistant\n";
            if (style == "qwen-no-think") prompt += "<think>\n\n</think>\n\n";
            if (style == "qwen-think") prompt += "<think>\n";
        } else {
            return 9;
        }
    }
    std::vector<llama_token> tokens(context);
    int n = llama_tokenize(vocab, prompt.data(), prompt.size(), tokens.data(), tokens.size(), true, style != "raw");
    if (n < 1 || n + max_tokens > context) return 6;
    auto * sampler = llama_sampler_chain_init(llama_sampler_chain_default_params());
    if (!policy.empty()) {
        const char * grammar = policy == "balanced-row/1" ? R"(root ::= "[" integer "," integer "," remainder "]"
integer ::= "0" | "-"? [1-9] [0-9]*
remainder ::= "-1" | "0" | "1"
)" : R"gbnf(root ::= plan | question
plan ::= "{\"goal\":" text ",\"audience\":" text ",\"purpose\":" text ",\"files\":[" file ("," file){0,5} "]}"
question ::= "{\"question\":" text "}"
text ::= "\"" [^"\\\x00-\x1f]+ "\""
file ::= "\"" [a-zA-Z0-9] [a-zA-Z0-9_.-]* ".json\""
)gbnf";
        auto * constraint = llama_sampler_init_grammar(vocab, grammar, "root");
        if (!constraint) return 10;
        llama_sampler_chain_add(sampler, constraint);
        std::cerr << "JEV_GRAMMAR " << policy << '\n';
    }
    llama_sampler_chain_add(sampler, llama_sampler_init_greedy());
    if (llama_decode(ctx, llama_batch_get_one(tokens.data(), n)) != 0) return 7;
    const auto decode_started = std::chrono::steady_clock::now();
    for (int i = 0; i < max_tokens; ++i) {
        auto token = llama_sampler_sample(sampler, ctx, -1);
        if (llama_vocab_is_eog(vocab, token)) break;
        char piece[1024];
        int length = llama_token_to_piece(vocab, token, piece, sizeof(piece), 0, style == "qwen-think");
        if (length < 0) return 8;
        std::cout.write(piece, length);
        std::cout.flush();
        const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now() - decode_started).count();
        std::cerr << "JEV_TOKEN " << i + 1 << ' ' << ms << '\n';
        if (i + 1 < max_tokens && llama_decode(ctx, llama_batch_get_one(&token, 1)) != 0) return 7;
    }
    llama_sampler_free(sampler);
    llama_free(ctx);
    llama_model_free(model);
    gguf_free(metadata);
    for (const auto & mapping : set.mappings) munmap(mapping.first, mapping.second);
    llama_backend_free();
    return 0;
}

int main(int argc, char ** argv) {
    if (argc != 7 && argc != 8) return 2;
    const std::string policy = argc == 8 ? argv[7] : "";
    if (argc == 8 && policy != "balanced-row/1" && policy != "evidence-plan/1") return 2;
    try { return run(argv[1], argv[2], std::stoi(argv[3]), std::stoi(argv[4]), std::stoi(argv[5]), argv[6], policy); }
    catch (const std::exception & error) { std::cerr << error.what() << '\n'; return 2; }
}
