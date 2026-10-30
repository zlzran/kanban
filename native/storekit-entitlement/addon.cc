#include <node_api.h>
#include <cstdlib>
#include <string>
#include <vector>

extern "C" char* yishankanban_check_entitlement(const char* product_id);

struct QueryWork {
  napi_async_work work = nullptr;
  napi_deferred deferred = nullptr;
  std::string product_id;
  std::string result;
};

static void ExecuteQuery(napi_env, void* raw) {
  auto* query = static_cast<QueryWork*>(raw);
  char* result = yishankanban_check_entitlement(query->product_id.c_str());
  if (result != nullptr) {
    query->result = result;
    std::free(result);
  }
}

static void CompleteQuery(napi_env env, napi_status status, void* raw) {
  auto* query = static_cast<QueryWork*>(raw);
  if (status != napi_ok || query->result.empty()) {
    napi_value message;
    napi_value error;
    napi_create_string_utf8(env, "StoreKit entitlement query failed", NAPI_AUTO_LENGTH, &message);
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

static napi_value CheckEntitlement(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc != 1) {
    napi_throw_type_error(env, nullptr, "A product identifier is required");
    return nullptr;
  }
  size_t length = 0;
  if (napi_get_value_string_utf8(env, args[0], nullptr, 0, &length) != napi_ok) {
    napi_throw_type_error(env, nullptr, "The product identifier must be a string");
    return nullptr;
  }
  auto* query = new QueryWork();
  std::vector<char> product_id_buffer(length + 1);
  if (napi_get_value_string_utf8(env, args[0], product_id_buffer.data(), product_id_buffer.size(), &length) != napi_ok) {
    delete query;
    napi_throw_type_error(env, nullptr, "The product identifier could not be read");
    return nullptr;
  }
  query->product_id.assign(product_id_buffer.data(), length);

  napi_value promise;
  napi_create_promise(env, &query->deferred, &promise);
  napi_value resource_name;
  napi_create_string_utf8(env, "YishanKanbanStoreKitEntitlement", NAPI_AUTO_LENGTH, &resource_name);
  napi_create_async_work(env, nullptr, resource_name, ExecuteQuery, CompleteQuery, query, &query->work);
  napi_queue_async_work(env, query->work);
  return promise;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor descriptor = {
    "checkEntitlement", nullptr, CheckEntitlement, nullptr, nullptr, nullptr, napi_default, nullptr
  };
  napi_define_properties(env, exports, 1, &descriptor);
  return exports;
}
