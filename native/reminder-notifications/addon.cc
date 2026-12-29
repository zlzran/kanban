#include <node_api.h>
#include <cstdlib>
#include <string>
#include <vector>

extern "C" char* yishankanban_reminder_notification_request(const char* request);
#include <mutex>
extern "C" void yishankanban_reminder_notification_initialize(void (*ready)());

static std::mutex responseMutex;
static napi_threadsafe_function responseCallback = nullptr;

static void ResponseReady() {
  std::lock_guard<std::mutex> lock(responseMutex);
  if (responseCallback) napi_call_threadsafe_function(responseCallback, nullptr, napi_tsfn_nonblocking);
}

static void ReleaseCallback(void*) {
  std::lock_guard<std::mutex> lock(responseMutex);
  if (responseCallback) napi_release_threadsafe_function(responseCallback, napi_tsfn_abort);
  responseCallback = nullptr;
}

static napi_value OnResponse(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value callback, name;
  napi_get_cb_info(env, info, &argc, &callback, nullptr, nullptr);
  napi_create_string_utf8(env, "ReminderAction", NAPI_AUTO_LENGTH, &name);
  std::lock_guard<std::mutex> lock(responseMutex);
  // One wake-up drains the entire durable queue, including cold-start responses.
  if (argc && !responseCallback && napi_create_threadsafe_function(env, callback, nullptr, name,
      1, 1, nullptr, nullptr, nullptr, nullptr, &responseCallback) == napi_ok) {
    napi_unref_threadsafe_function(env, responseCallback);
    napi_add_env_cleanup_hook(env, ReleaseCallback, nullptr);
  }
  return nullptr;
}

struct RequestWork { napi_async_work work = nullptr; napi_deferred deferred = nullptr; std::string request; std::string result; };

static void Execute(napi_env, void* raw) {
  auto* work = static_cast<RequestWork*>(raw);
  char* result = yishankanban_reminder_notification_request(work->request.c_str());
  if (result) { work->result = result; std::free(result); }
}

static void Complete(napi_env env, napi_status status, void* raw) {
  auto* work = static_cast<RequestWork*>(raw);
  if (status != napi_ok || work->result.empty()) {
    napi_value message, error;
    napi_create_string_utf8(env, "Reminder notification request failed", NAPI_AUTO_LENGTH, &message);
    napi_create_error(env, nullptr, message, &error);
    napi_reject_deferred(env, work->deferred, error);
  } else {
    napi_value value;
    napi_create_string_utf8(env, work->result.c_str(), work->result.size(), &value);
    napi_resolve_deferred(env, work->deferred, value);
  }
  napi_delete_async_work(env, work->work);
  delete work;
}

static napi_value Request(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value args[1]; napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc != 1) { napi_throw_type_error(env, nullptr, "A JSON request is required"); return nullptr; }
  size_t length = 0;
  if (napi_get_value_string_utf8(env, args[0], nullptr, 0, &length) != napi_ok) {
    napi_throw_type_error(env, nullptr, "The request must be a string"); return nullptr;
  }
  std::vector<char> buffer(length + 1); auto* work = new RequestWork();
  napi_get_value_string_utf8(env, args[0], buffer.data(), buffer.size(), &length);
  work->request.assign(buffer.data(), length);
  napi_value promise, name; napi_create_promise(env, &work->deferred, &promise);
  napi_create_string_utf8(env, "YishanKanbanReminderNotificationRequest", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, nullptr, name, Execute, Complete, work, &work->work);
  napi_queue_async_work(env, work->work); return promise;
}

NAPI_MODULE_INIT() {
  yishankanban_reminder_notification_initialize(ResponseReady);
  napi_property_descriptor onResponse = { "onResponse", nullptr, OnResponse, nullptr, nullptr, nullptr, napi_default, nullptr };
  napi_define_properties(env, exports, 1, &onResponse);
  napi_property_descriptor descriptor = { "request", nullptr, Request, nullptr, nullptr, nullptr, napi_default, nullptr };
  napi_define_properties(env, exports, 1, &descriptor); return exports;
}
