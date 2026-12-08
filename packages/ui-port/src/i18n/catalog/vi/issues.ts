import type { LocaleSection } from "../../types";
import type { issues as en } from "../en/issues";

/** `issue.<code>`: every domain IssueCode plus the UI-only `form.*` and `auth.*` codes. */
export const issues = {
  // domain IssueCode (@kvitbit/domain action.ts)
  "issue.ico.checksum": "IČO này không hợp lệ. Hãy kiểm tra lại các chữ số.",
  "issue.vat.not_allowed_for_regime":
    "Cách áp dụng thuế GTGT này không khả dụng với chế độ thuế của bạn.",
  "issue.document.buyer_vat_id_required":
    "Cần mã số thuế của khách hàng cho cách áp dụng thuế GTGT này.",
  "issue.document.lines_required": "Thêm ít nhất một dòng hàng.",
  "issue.document.due_before_issue": "Hạn thanh toán không được trước ngày phát hành.",
  "issue.credit_note.exceeds_original": "Hóa đơn điều chỉnh không được vượt quá chứng từ gốc.",
  "issue.final_invoice.proforma_unpaid": "Hóa đơn chiếu lệ chưa được thanh toán.",
  "issue.payment.currency_mismatch":
    "Tiền tệ của khoản thanh toán phải trùng với tiền tệ của chứng từ.",
  "issue.payment.has_tax_document":
    "Đã phát hành chứng từ thuế cho khoản thanh toán này. Hãy hủy nó bằng hóa đơn điều chỉnh trước.",
  "issue.numbering.pattern_invalid":
    "Mẫu số không hợp lệ. Mẫu cần có bộ đếm như NNNN, ví dụ YYYY-NNNN.",
  "issue.qr.field_too_long": "Một thông tin thanh toán quá dài để đưa vào mã QR.",
  "issue.fx.rate_missing": "Không có tỷ giá cho ngày này.",
  "issue.fx.manual_rate_invalid": "Nhập tỷ giá và số lượng là số dương.",
  "issue.fx.manual_not_allowed_for_czk": "Không thể đặt tỷ giá nhập tay cho CZK.",
  "issue.attachment.too_large": "Tệp quá lớn.",
  "issue.attachment.type_rejected": "Loại tệp này không được hỗ trợ.",
  "issue.schedule.cadence_invalid": "Chu kỳ lặp lại không hợp lệ.",
  "issue.schedule.missed_occurrences": "Lịch đã bị tạm dừng vì bỏ lỡ nhiều lần phát hành.",
  "issue.schedule.contact_email_required":
    "Thêm email nhận hóa đơn cho liên hệ trước khi tự động gửi email các chứng từ định kỳ.",
  "issue.workspace.slug_invalid": "Chỉ dùng chữ thường, chữ số và dấu gạch ngang.",
  "issue.workspace.slug_taken": "Địa chỉ này đã được sử dụng.",
  "issue.member.owner_cannot_leave": "Chủ sở hữu không thể rời đi. Hãy chuyển quyền sở hữu trước.",
  "issue.invitation.not_pending": "Lời mời này không còn ở trạng thái chờ.",
  "issue.bank_account.in_use":
    "Tài khoản ngân hàng này đang được chứng từ sử dụng hoặc được đặt làm mặc định.",
  "issue.bank_account.replacement_invalid":
    "Chọn một tài khoản khác có cùng loại tiền tệ để thay thế.",
  "issue.branding.image_too_large": "Hình ảnh quá lớn. Giới hạn là 2 MB.",
  "issue.branding.image_type_rejected": "Dùng hình ảnh PNG hoặc JPEG.",
  "issue.branding.accent_invalid": "Nhập màu theo dạng #RRGGBB.",
  "issue.theme.json_invalid": "Tệp này không phải bản xuất hợp lệ từ Material Theme Builder.",
  "issue.theme.too_large": "Tệp giao diện quá lớn. Giới hạn là 64 KB.",
  "issue.theme.seed_invalid": "Nhập màu gốc theo dạng #RRGGBB.",
  "issue.theme.low_contrast": "Một số màu trong giao diện này có độ tương phản thấp.",
  "issue.reminder.document_settled": "Chứng từ đã được tất toán nên không gửi nhắc thanh toán.",
  "issue.expense.incomplete": "Chi phí còn thiếu thông tin bắt buộc.",
  "issue.export.not_ready": "Bản xuất vẫn đang được chuẩn bị.",
  "issue.page.cursor_mismatch": "Danh sách đã thay đổi. Hãy tải lại từ đầu.",
  "issue.request.malformed": "Không hiểu được yêu cầu.",
  "issue.mcp.confirmation_invalid": "Xác nhận không hợp lệ.",
  "issue.mcp.confirmation_mismatch": "Xác nhận không khớp với thao tác được yêu cầu.",
  "issue.mcp.confirmation_expired": "Xác nhận đã hết hạn. Hãy yêu cầu lại.",
  "issue.mcp.confirmation_required": "Thao tác này cần bạn xác nhận.",

  // UI-only form codes (spec rule F1)
  "issue.form.required": "Trường này là bắt buộc.",
  "issue.form.invalid": "Hãy kiểm tra giá trị này.",
  "issue.form.validation_unavailable": "Hiện không thể kiểm tra dữ liệu. Hãy thử lại.",
  "issue.form.decimal_invalid": "Nhập một số, ví dụ 1 234,50.",
  "issue.form.integer_invalid": "Nhập một số nguyên.",
  "issue.form.email_invalid": "Nhập địa chỉ email hợp lệ.",
  "issue.form.date_invalid": "Nhập ngày hợp lệ.",
  "issue.form.date_range_invalid": "Ngày kết thúc không được trước ngày bắt đầu.",
  "issue.form.url_invalid": "Nhập địa chỉ web hợp lệ.",
  "issue.form.too_long": "Dùng tối đa {max} ký tự.",
  "issue.form.min_value": "Giá trị phải tối thiểu là {min}.",
  "issue.form.max_value": "Giá trị phải tối đa là {max}.",
  "issue.form.positive_required": "Giá trị phải lớn hơn 0.",
  "issue.form.ico_format": "IČO gồm 8 chữ số.",
  "issue.form.dic_invalid": "Nhập mã số thuế Séc dạng CZ kèm 8 đến 10 chữ số.",
  "issue.form.vat_id_invalid": "Mã số thuế GTGT này không đúng định dạng dùng tại {country}.",
  "issue.form.vat_id_country_unknown":
    "Mã số thuế GTGT phải bắt đầu bằng mã quốc gia EU, ví dụ CZ hoặc DE.",
  "issue.form.iban_invalid": "Nhập IBAN hợp lệ.",
  "issue.form.bic_invalid": "Nhập BIC hợp lệ (8 hoặc 11 ký tự).",
  "issue.form.bank_account_invalid": "Nhập số tài khoản Séc hợp lệ, ví dụ 19-2000145399/0800.",
  "issue.form.hex_color_invalid": "Nhập màu theo dạng #RRGGBB.",
  "issue.form.password_mismatch": "Mật khẩu không khớp.",
  "issue.form.password_too_short": "Dùng ít nhất {min} ký tự.",
  "issue.form.terms_required": "Vui lòng chấp nhận điều khoản để tiếp tục.",
  "issue.form.confirmation_mismatch": "Văn bản không khớp.",
  "issue.form.file_too_large": "Tệp lớn hơn {megabytes} MB.",
  "issue.form.file_type_rejected": "Loại tệp này không được hỗ trợ.",
  "issue.form.scopes_required": "Chọn ít nhất một quyền.",
  "issue.form.vat_sum_mismatch":
    "Bảng phân tích thuế GTGT không khớp với tổng cộng. Chênh lệch: {difference}.",

  // Better Auth outcomes mapped by the auth adapter (spec 5)
  "issue.auth.invalid_credentials": "Email hoặc mật khẩu không đúng.",
  "issue.auth.email_not_verified":
    "Hãy xác nhận địa chỉ email trước. Chúng tôi đã gửi cho bạn một liên kết.",
  "issue.auth.email_taken": "Đã có tài khoản dùng email này. Hãy đăng nhập.",
  "issue.auth.password_weak": "Chọn mật khẩu mạnh hơn: ít nhất 10 ký tự và không dễ đoán.",
  "issue.auth.password_breached":
    "Mật khẩu này đã xuất hiện trong một vụ rò rỉ dữ liệu. Hãy chọn mật khẩu khác.",
  "issue.auth.password_wrong": "Mật khẩu hiện tại không đúng.",
  "issue.auth.bot_proof_required": "Vui lòng hoàn tất bước xác minh bạn là người.",
  "issue.auth.link_expired": "Liên kết này đã hết hạn hoặc đã được sử dụng.",
  "issue.auth.passkey_failed":
    "Không thể dùng khóa truy cập. Hãy thử lại hoặc dùng cách đăng nhập khác.",
  "issue.auth.passkey_unsupported": "Thiết bị hoặc trình duyệt này không hỗ trợ khóa truy cập.",
  "issue.auth.last_sign_in_method": "Bạn không thể gỡ cách đăng nhập duy nhất của mình.",
  "issue.auth.sole_owner":
    "Bạn là chủ sở hữu duy nhất của một không gian làm việc. Hãy chuyển quyền sở hữu hoặc đóng nó trước.",
  "issue.auth.email_unchanged": "Đây đã là địa chỉ email của bạn.",
} as const satisfies LocaleSection<"vi", typeof en>;
