/* -*- mode: C; c-file-style: "gnu"; indent-tabs-mode: nil; -*- */

#include <clutter/clutter.h>
#include <cogl/cogl.h>
#include <meta/display.h>
#include <meta/util.h>
#include <meta/meta-plugin.h>
#include <st/st.h>

#include "qrcodegen.h"

#include "shell-qr-code-generator.h"

typedef struct _ShellQrCodeGeneratorPrivate  ShellQrCodeGeneratorPrivate;

#define BYTES_PER_R8G8B8 3
#define BYTES_PER_R8G8B8A8 4
#define BYTES_PER_FORMAT(format) \
  ((format) == COGL_PIXEL_FORMAT_RGB_888 ? BYTES_PER_R8G8B8 : BYTES_PER_R8G8B8A8)

struct _ShellQrCodeGenerator
{
  GObject parent_instance;

  ShellQrCodeGeneratorPrivate *priv;
};

struct _ShellQrCodeGeneratorPrivate
{
  char *url;
  size_t width;
  size_t height;
  ClutterColor *bg_color;
  ClutterColor *fg_color;
  GTask *image_task;
  GTask *icon_task;
};

G_DEFINE_TYPE_WITH_PRIVATE (ShellQrCodeGenerator, shell_qr_code_generator, G_TYPE_OBJECT);

static void
shell_qr_code_generator_dispose (GObject *object)
{
  ShellQrCodeGenerator *self = SHELL_QR_CODE_GENERATOR (object);
  g_clear_pointer (&self->priv->url, g_free);
  g_clear_pointer (&self->priv->bg_color, clutter_color_free);
  g_clear_pointer (&self->priv->fg_color, clutter_color_free);
}

static void
shell_qr_code_generator_class_init (ShellQrCodeGeneratorClass *qr_code_generator_class)
{
  GObjectClass *gobject_class = (GObjectClass *) qr_code_generator_class;
  gobject_class->dispose = shell_qr_code_generator_dispose;
}

static void
shell_qr_code_generator_init (ShellQrCodeGenerator *qr_code_generator)
{
  qr_code_generator->priv = shell_qr_code_generator_get_instance_private (qr_code_generator);
}

static void
fill_pixel (GByteArray         *array,
            const ClutterColor *color,
            CoglPixelFormat     pixel_format,
            int                 pixel_size)
{
  guint i;

  for (i = 0; i < pixel_size; i++)
    {
      g_byte_array_append (array, &color->red, 1);
      g_byte_array_append (array, &color->green, 1);
      g_byte_array_append (array, &color->blue, 1);

      if (pixel_format == COGL_PIXEL_FORMAT_RGBA_8888)
        g_byte_array_append (array, &color->alpha, 1);
    }
}


static guint8 *
generate_icon (const char          *url,
               size_t               size,
               const ClutterColor  *bg_color,
               const ClutterColor  *fg_color,
               size_t              *out_size,
               CoglPixelFormat     *out_pixel_format,
               GCancellable        *cancellable,
               GError             **error)
{
  g_autoptr (GByteArray) qr_matrix = NULL;
  uint8_t qr_code[qrcodegen_BUFFER_LEN_FOR_VERSION (qrcodegen_VERSION_MAX)];
  uint8_t temp_buf[qrcodegen_BUFFER_LEN_FOR_VERSION (qrcodegen_VERSION_MAX)];
  static const ClutterColor white_color = CLUTTER_COLOR_INIT (255, 255, 255, 255);
  static const ClutterColor black_color = CLUTTER_COLOR_INIT (0, 0, 0, 255);
  CoglPixelFormat pixel_format;
  gint pixel_size, qr_size, total_size;
  gint column, row, i;

  if (g_cancellable_set_error_if_cancelled (cancellable, error))
    return FALSE;

  if (!qrcodegen_encodeText (url,
                             temp_buf,
                             qr_code,
                             qrcodegen_Ecc_MEDIUM,
                             qrcodegen_VERSION_MIN,
                             qrcodegen_VERSION_MAX,
                             qrcodegen_Mask_AUTO,
                             FALSE))
    {
      g_set_error (error,
                   G_IO_ERROR,
                   G_IO_ERROR_FAILED,
                   "QRCode generation failed for url %s",
                   url);
      return NULL;
    }

  if (g_cancellable_set_error_if_cancelled (cancellable, error))
    return FALSE;

  qr_size = qrcodegen_getSize (qr_code);
  pixel_size = MAX (1, size / qr_size);
  total_size = qr_size * pixel_size;

  if (!bg_color)
    bg_color = &white_color;

  if (!fg_color)
    fg_color = &black_color;


  if (bg_color->alpha == 255 && fg_color->alpha == 255)
    pixel_format = COGL_PIXEL_FORMAT_RGB_888;
  else
    pixel_format = COGL_PIXEL_FORMAT_RGBA_8888;

  qr_matrix = g_byte_array_sized_new (total_size * total_size * pixel_size *
                                      BYTES_PER_FORMAT (pixel_format));

  for (column = 0; column < total_size; column++)
    {
      for (i = 0; i < pixel_size; i++)
        {
          for (row = 0; row < qr_size; row++)
            {
              if (qrcodegen_getModule (qr_code, column, row))
                fill_pixel (qr_matrix, fg_color, pixel_format, pixel_size);
              else
                fill_pixel (qr_matrix, bg_color, pixel_format, pixel_size);
            }
        }

      if (g_cancellable_set_error_if_cancelled (cancellable, error))
        return FALSE;
    }

  if (out_size)
    *out_size = total_size;
  if (pixel_format)
    *out_pixel_format = pixel_format;

  return g_byte_array_steal (qr_matrix, NULL);
}

typedef struct
{
  CoglPixelFormat pixel_format;
  guint8 *pixel_data;
  size_t  size;
} QrCodeData;

static void
qr_code_data_free (QrCodeData *qrcode_data)
{
  g_free (qrcode_data->pixel_data);
  g_free (qrcode_data);
}

G_DEFINE_AUTOPTR_CLEANUP_FUNC (QrCodeData, qr_code_data_free);

static void
qr_code_generator_thread (GTask        *task,
                          gpointer      source,
                          gpointer      task_data,
                          GCancellable *cancellable)
{
  GError *error = NULL;
  ShellQrCodeGenerator *self = task_data;
  g_autofree guint8 *pixel_data = NULL;
  g_autoptr (QrCodeData) qrcode_data = NULL;
  CoglPixelFormat pixel_format;
  size_t actual_size;

  if (g_task_return_error_if_cancelled (task))
    return;

  pixel_data = generate_icon (self->priv->url,
                              MAX (self->priv->width, self->priv->height),
                              self->priv->bg_color,
                              self->priv->fg_color,
                              &actual_size,
                              &pixel_format,
                              cancellable,
                              &error);

  if (g_task_return_error_if_cancelled (task))
    return;

  if (error != NULL)
    {
      g_task_return_error (task, error);
      return;
    }

  qrcode_data = g_new (QrCodeData, 1);
  qrcode_data->pixel_data = g_steal_pointer (&pixel_data);
  qrcode_data->size = actual_size;
  qrcode_data->pixel_format = pixel_format;
  g_task_return_pointer (task, g_steal_pointer (&qrcode_data),
                         (GDestroyNotify) qr_code_data_free);
}

static void
on_image_task_complete (ShellQrCodeGenerator *self,
                        GAsyncResult         *result,
                        gpointer              user_data)
{
  g_autoptr (QrCodeData) qrcode_data = NULL;
  g_autoptr (ClutterContent) content = NULL;
  g_autoptr (GError) error = NULL;
  gboolean data_set;

  qrcode_data = g_task_propagate_pointer (G_TASK (result), &error);

  if (error != NULL)
    {
      g_task_return_error (self->priv->icon_task, g_steal_pointer (&error));
      return;
    }

  content = st_image_content_new_with_preferred_size (self->priv->width,
                                                      self->priv->height);
  data_set = clutter_image_set_data (CLUTTER_IMAGE (content),
                                     qrcode_data->pixel_data,
                                     qrcode_data->pixel_format,
                                     qrcode_data->size,
                                     qrcode_data->size,
                                     qrcode_data->size *
                                     BYTES_PER_FORMAT (qrcode_data->pixel_format),
                                     &error);

  if (!data_set)
    {
      g_task_return_error (self->priv->icon_task, g_steal_pointer (&error));
      return;
    }

  g_task_return_pointer (self->priv->icon_task, g_steal_pointer (&content), g_object_unref);
  g_clear_object (&self->priv->image_task);
}

/**
 * shell_qr_code_generator_generate_qr_code:
 * @self: the #ShellQrCodeGenerator
 * @url: the URL of which generate the qr code
 * @width: The width of the qrcode
 * @height: The height of the qrcode
 * @bg_color: (nullable): The background color of the code
 * @fg_color: (nullable): The foreground color of the code
 * @cancellable: (nullable): A #GCancellable to cancel teh operation
 * @callback: (scope async): function to call returning success or failure
 *   of the async grabbing
 * @user_data: the data to pass to callback function
 *
 * Generates the QrCode asynchronously.
 *
 * Use shell_qr_code_generator_generate_qr_code_finish() to complete it.
 */
void
shell_qr_code_generator_generate_qr_code (ShellQrCodeGenerator *self,
                                          const char           *url,
                                          size_t                width,
                                          size_t                height,
                                          const ClutterColor   *bg_color,
                                          const ClutterColor   *fg_color,
                                          GCancellable         *cancellable,
                                          GAsyncReadyCallback   callback,
                                          gpointer              user_data)
{
  ShellQrCodeGeneratorPrivate *priv;

  g_return_if_fail (SHELL_IS_QR_CODE_GENERATOR (self));

  priv = self->priv;

  if (!url || *url == '\0')
    {
      if (callback)
        g_task_report_new_error (self,
                                 callback,
                                 user_data,
                                 shell_qr_code_generator_generate_qr_code,
                                 G_IO_ERROR,
                                 G_IO_ERROR_INVALID_DATA,
                                 "No valid QR code uri is provided");
      return;
    }

  if (width != height)
    {
      if (callback)
        g_task_report_new_error (self,
                                 callback,
                                 user_data,
                                 shell_qr_code_generator_generate_qr_code,
                                 G_IO_ERROR,
                                 G_IO_ERROR_INVALID_DATA,
                                 "Qr code size mismatch");
      return;
    }

  if (priv->url != NULL)
    {
      if (callback)
        g_task_report_new_error (self,
                                 callback,
                                 user_data,
                                 shell_qr_code_generator_generate_qr_code,
                                 G_IO_ERROR,
                                 G_IO_ERROR_PENDING,
                                 "Only one QR code generator operation at a time "
                                 "is permitted");
      return;
    }

  priv->url = g_strdup (url);
  priv->width = width;
  priv->height = height;
  priv->bg_color = clutter_color_copy (bg_color);
  priv->fg_color = clutter_color_copy (fg_color);

  priv->icon_task = g_task_new (self, cancellable, callback, user_data);
  g_task_set_source_tag (priv->icon_task, shell_qr_code_generator_generate_qr_code);
  g_task_set_task_data (priv->icon_task, self, NULL);

  priv->image_task = g_task_new (self, cancellable,
                                 (GAsyncReadyCallback) on_image_task_complete, NULL);
  g_task_set_source_tag (priv->image_task, on_image_task_complete);
  g_task_set_task_data (priv->image_task, self, NULL);
  g_task_run_in_thread (priv->image_task, qr_code_generator_thread);
}

/**
 * shell_qr_code_generator_generate_qr_code_finish:
 * @self: the #ShellQrCodeGenerator
 * @result: the #GAsyncResult that was provided to the callback
 * @error: #GError for error reporting
 *
 * Finish the asynchronous operation started by
 * shell_qr_code_generator_generate_qr_code()
 * and obtain its result.
 *
 * Returns: (transfer full): a #GIcon of the QR code
 *
 */
GIcon *
shell_qr_code_generator_generate_qr_code_finish (ShellQrCodeGenerator   *self,
                                                 GAsyncResult           *result,
                                                 GError                **error)
{
  g_return_val_if_fail (SHELL_IS_QR_CODE_GENERATOR (self), FALSE);
  g_return_val_if_fail (G_IS_TASK (result), FALSE);
  g_return_val_if_fail (g_async_result_is_tagged (result,
                                                  shell_qr_code_generator_generate_qr_code),
                        NULL);
  g_clear_pointer (&self->priv->url, g_free);
  g_clear_pointer (&self->priv->bg_color, clutter_color_free);
  g_clear_pointer (&self->priv->fg_color, clutter_color_free);
  return g_task_propagate_pointer (G_TASK (result), error);
}

ShellQrCodeGenerator *
shell_qr_code_generator_new (void)
{
  return g_object_new (SHELL_TYPE_QR_CODE_GENERATOR, NULL);
}
