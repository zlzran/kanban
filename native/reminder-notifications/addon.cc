#include <node_api.h>
#include <cstdlib>
#include <string>
#include <vector>

extern "C" char* yishankanban_reminder_notification_request(const char* request);
extern "C" void yishankanban_reminder_notification_initialize();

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
  yishankanban_reminder_notification_initialize();
  napi_property_descriptor descriptor = { "request", nullptr, Request, nullptr, nullptr, nullptr, napi_default, nullptr };
  napi_define_properties(env, exports, 1, &descriptor); return exports;
}
