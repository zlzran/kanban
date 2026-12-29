import Foundation
import StoreKit

private struct EntitlementResponse: Codable {
    let status: String
    let productId: String
    let transactionId: String?
    let revocationDate: String?
    let error: String?
}

private final class ResponseBox: @unchecked Sendable {
    private let lock = NSLock()
    private var value: EntitlementResponse?

    func store(_ response: EntitlementResponse) {
        lock.lock()
        value = response
        lock.unlock()
    }

    func load() -> EntitlementResponse? {
        lock.lock()
        let response = value
        lock.unlock()
        return response
    }
}

private func encoded(_ response: EntitlementResponse) -> UnsafeMutablePointer<CChar>? {
    do {
        let data = try JSONEncoder().encode(response)
        guard let string = String(data: data, encoding: .utf8) else { return nil }
        return strdup(string)
    } catch {
        return strdup("{\"status\":\"error\",\"productId\":\"\",\"error\":\"Could not encode StoreKit result\"}")
    }
}

@_cdecl("yishankanban_check_entitlement")
public func yishankanbanCheckEntitlement(_ rawProductId: UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>? {
    guard let rawProductId else {
        return encoded(EntitlementResponse(status: "error", productId: "", transactionId: nil, revocationDate: nil, error: "Missing product identifier"))
    }
    let productId = String(cString: rawProductId)
    guard productId == "com.seanran.yishankanban.pro",
          Bundle.main.bundleIdentifier == "com.seanran.yishankanban" else {
        return encoded(EntitlementResponse(status: "error", productId: productId, transactionId: nil, revocationDate: nil, error: nil))
    }
    guard #available(macOS 12.0, *) else {
        return encoded(EntitlementResponse(status: "unsupported", productId: productId, transactionId: nil, revocationDate: nil, error: "StoreKit 2 requires macOS 12 or later"))
    }

    let semaphore = DispatchSemaphore(value: 0)
    let response = ResponseBox()

    Task.detached(priority: .userInitiated) {
        var matchingUnverifiedError: String?
        for await result in Transaction.currentEntitlements {
            switch result {
            case .verified(let transaction):
                guard transaction.productID == productId,
                      transaction.appBundleID == Bundle.main.bundleIdentifier,
                      transaction.productType == .nonConsumable else { continue }
                let revokedAt = transaction.revocationDate.map { ISO8601DateFormatter().string(from: $0) }
                response.store(EntitlementResponse(
                    status: revokedAt == nil ? "entitled" : "revoked",
                    productId: productId,
                    transactionId: String(transaction.id),
                    revocationDate: revokedAt,
                    error: nil
                ))
                semaphore.signal()
                return
            case .unverified(let transaction, let verificationError):
                if transaction.productID == productId {
                    matchingUnverifiedError = String(describing: verificationError)
                }
            }
        }
        // Refunded purchases can disappear from currentEntitlements. Check the
        // signed latest transaction for a positive revocation signal.
        if case .verified(let latest)? = await Transaction.latest(for: productId),
           latest.productID == productId, latest.appBundleID == Bundle.main.bundleIdentifier,
           latest.productType == .nonConsumable, let revoked = latest.revocationDate {
            response.store(EntitlementResponse(status: "revoked", productId: productId,
                transactionId: String(latest.id), revocationDate: ISO8601DateFormatter().string(from: revoked), error: nil))
            semaphore.signal()
            return
        }
        response.store(matchingUnverifiedError == nil
            ? EntitlementResponse(status: "not_entitled", productId: productId, transactionId: nil, revocationDate: nil, error: nil)
            : EntitlementResponse(status: "unverified", productId: productId, transactionId: nil, revocationDate: nil, error: matchingUnverifiedError))
        semaphore.signal()
    }

    if semaphore.wait(timeout: .now() + 20) == .timedOut {
        return encoded(EntitlementResponse(status: "error", productId: productId, transactionId: nil, revocationDate: nil, error: "StoreKit entitlement query timed out"))
    }
    let completed = response.load()
    return encoded(completed ?? EntitlementResponse(status: "error", productId: productId, transactionId: nil, revocationDate: nil, error: "StoreKit returned no result"))
}
