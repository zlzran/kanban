#include <node_api.h>
#include <cstdlib>
#include <string>
#include <vector>

extern "C" char* yishankanban_cloudkit_request(const char* request);

struct RequestWork {
  napi_async_work work = nullptr;
  napi_deferred deferred = nullptr;
  std::string request;
  std::string result;
};

static void ExecuteRequest(napi_env, void* raw) {
  auto* query = static_cast<RequestWork*>(raw);
  char* result = yishankanban_cloudkit_request(query->request.c_str());
  if (result != nullptr) { query->result = result; std::free(result); }
}

static void CompleteRequest(napi_env env, napi_status status, void* raw) {
  auto* query = static_cast<RequestWork*>(raw);
  if (status != napi_ok || query->result.empty()) {
    napi_value message, error;
    napi_create_string_utf8(env, "CloudKit request failed", NAPI_AUTO_LENGTH, &message);
    napi_create_error(env, nullptr, message, &error);
    napi_reject_deferred(env, query->deferred, error);
  } else {
    napi_value result;
    napi_create_string_utf8(env, query->result.c_str(), query->result.size(), &result);
    napi_resolve_deferred(env, query->deferred, result);
  }
  napi_delete_async_work(env, query->work);
  delete query;
}

static napi_value Request(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc != 1) { napi_throw_type_error(env, nullptr, "A JSON request is required"); return nullptr; }
  size_t length = 0;
  if (napi_get_value_string_utf8(env, args[0], nullptr, 0, &length) != napi_ok) {
    napi_throw_type_error(env, nullptr, "The request must be a string"); return nullptr;
  }
  std::vector<char> buffer(length + 1);
  auto* query = new RequestWork();
  if (napi_get_value_string_utf8(env, args[0], buffer.data(), buffer.size(), &length) != napi_ok) {
    delete query; napi_throw_type_error(env, nullptr, "The request could not be read"); return nullptr;
  }
  query->request.assign(buffer.data(), length);
  napi_value promise, resource_name;
  napi_create_promise(env, &query->deferred, &promise);
  napi_create_string_utf8(env, "YishanKanbanCloudKitRequest", NAPI_AUTO_LENGTH, &resource_name);
  napi_create_async_work(env, nullptr, resource_name, ExecuteRequest, CompleteRequest, query, &query->work);
  napi_queue_async_work(env, query->work);
  return promise;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor descriptor = {
    "request", nullptr, Request, nullptr, nullptr, nullptr, napi_default, nullptr
  };
  napi_define_properties(env, exports, 1, &descriptor);
  return exports;
}
