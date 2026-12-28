# Images

The image library keeps your organisation's images for emails, brand kit logos and form landing
pages. Mailora resizes each image for email and serves it from its own address, so it keeps working
in emails already sent, and nobody needs an image host.

![The image library](../screenshots/guides/images-library.png)

## Add images

_Everyone who can edit emails: designers, campaign and marketing managers, administrators and
owners. Read-only members and analysts can see the library and copy addresses._

Go to **Images**, then:

- **Upload images**: choose one or more files, or drag them onto the page. JPEG, PNG, GIF and WebP
  files up to 10 MB each are accepted. SVG files are not, because they can contain scripts. Images
  taller than 8,000 px (once 1200 px wide) are refused: they do not fit in an email. A long file name
  is shortened to 120 characters for the image's name. When Mailora is busy with other images, the
  app waits a few seconds and tries again by itself.
- **Import from address**: paste the `https://` address of an image on another website and choose
  **Import**. Mailora downloads it and keeps its own copy, so the email still shows the image if the
  original moves. Only public addresses work.

Each image is prepared for email as it is added:

- images wider than 1200 px are scaled down (twice the width of an email, for sharp screens);
- photos are saved as JPEG; images with transparency, PNGs and still GIFs as PNG; animated GIFs stay
  animated;
- a photo taken sideways on a phone is turned the right way up;
- camera details, the location a photo was taken, colour profiles and other embedded details are
  removed.

Adding an image that is already in the library opens the copy you have instead of storing it twice.
An organisation can add up to 200 images an hour.

## Describe and rename images

Choose an image to open it. You can change its **Name** (used to find it) and its **Default alt
text**, which describes the image for people who cannot see it. When you add the image to an email,
its alt text fills the block's **Alternative text** if that is empty. The dialog also shows the
image's size and its public address, with a button to copy it.

A good alt text says what matters about the picture in one sentence: _A bag of spring roast coffee beside
a cup_, not _image1_ or _photo of coffee_. If the picture contains words, repeat them.

![An image's details](../screenshots/guides/images-details.png)

## Use images

Wherever Mailora asks for an image, **Choose from library** opens the library: pick an image, or
upload or import one and it is used straight away.

- **Emails:** the **Image** block's **Image address** and the **Video** block's **Thumbnail
  address** (see [Email builder](./email-builder.md)).
- **Brand kits:** the logo (see [Brand kits](./brand-kits.md)).
- **Forms:** a landing page's image (see [Forms](./forms.md)).

![Choosing an image while designing an email](../screenshots/guides/builder-3-pick-image.png)

You can still type the address of an image hosted elsewhere.

## Delete images

Open the image and choose **Delete image**, then confirm. The dialog lists the emails, templates,
brand kits and forms that use the image first. Deleting removes the file: those, and any emails
already sent with it, will show a broken image. A deleted image cannot be brought back; upload it
again to get a new address.

Copies made before you deleted it may still be shown for a while: email services such as Gmail and
Outlook, browsers and any content delivery network keep images they have already loaded. If you
uploaded something by mistake, delete it as soon as you can.

## Storage

The library shows how much storage your images use. Each plan includes an amount (the optimised
size counts), shown with your other limits under **Billing** (in megabytes, rounded down to a tenth). When it is full, new uploads are
refused until you delete images or move to a larger plan (see [Billing](./billing.md)).
